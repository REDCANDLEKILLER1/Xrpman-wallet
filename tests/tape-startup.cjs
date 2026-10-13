const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const input=fs.readFileSync(process.argv[2]||'index.html','utf8');
const source=input.includes('<html') ? input.slice(input.indexOf('const Tape ='), input.indexOf('// ── HOLDERS',input.indexOf('const Tape ='))) : input;
const deadline=setTimeout(()=>{console.error('FAIL: tape startup hung');process.exit(1)},3000);
function fixture(){
 let resolveSeed, resolvePool, token={issuer:'issuer',currency:'TOKEN'},defer=false;
 const intervals=[],listeners={},calls=[],cached=Object.freeze({hash:'old',ts:100,amountXRP:2,amountTok:4});
 const client={on:(e,f)=>listeners[e]=f,off:()=>{},isConnected:()=>true,request:async r=>{calls.push(r);return {};}};
 const XRPL={isTxCritical:()=>defer,_tradePreparing:0,backpressureActive:()=>true,shouldDeferBackground:()=>true,get:async()=>client,_readDeadline:p=>p,req:(r,o)=>{calls.push({r,o});return new Promise(res=>resolveSeed=res);}};
 const Data={_poolFallback:()=>({account:'pool'}),getPool:()=>new Promise(res=>resolvePool=res),_ammtr_pool:{data:[cached]},parseTxList:rows=>rows};
 const c=vm.createContext({document:{hidden:false},short:x=>x,XRPL,Data,TK:()=>token,curCode:x=>x,lsGet:()=>null,now:()=>100000,DBG:{info:()=>{},warn:()=>{}},TKSYM:()=>'$TOKEN',setInterval:fn=>{intervals.push(fn);return intervals.length;},clearInterval:()=>{},setTimeout:()=>1,clearTimeout:()=>{},Set,Number,Object});
 vm.runInContext(source+';globalThis.tape=Tape',c);const tape=c.tape;tape._paint=()=>{};
 return {tape,Data,XRPL,document:c.document,calls,listeners,intervals,cached,seed:v=>resolveSeed(v),pool:v=>resolvePool(v),token:v=>token=v,defer:v=>defer=v};
}
const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
(async()=>{
 let f=fixture();await f.tape.start();await flush();
 assert.equal(f.intervals.length,1);assert(f.calls.some(c=>c.command==='subscribe'),'subscription starts while seed unresolved');assert.equal(f.tape.rows[0].hash,'old');assert.equal(f.cached._seq,undefined,'cached row untouched');assert.equal(f.calls.find(c=>c.r).o.timeoutMs,8000);assert.equal(f.calls.find(c=>c.r).o.foreground,true,'visible tape uses governed foreground queue even under background backpressure');
 f.tape.stop();f.seed({result:{transactions:[{hash:'late',ts:101,amountXRP:3}]}});await flush();assert(!f.tape.rows.some(x=>x.hash==='late'),'stopped seed ignored');
 f=fixture();f.Data._poolFallback=()=>null;const starting=f.tape.start();assert.equal(f.intervals.length,1,'timer installed before pool wait');f.tape.stop();f.token({issuer:'new',currency:'TOKEN'});f.pool({account:'old-pool'});await starting;assert.equal(f.tape._acct,null,'late pool cannot contaminate stopped tape');
 f=fixture();f.defer(true);await f.tape.start();assert.equal(f.calls.length,0,'transaction exclusion respected');f.defer(false);f.intervals[0]();await flush();assert(f.calls.some(c=>c.command==='subscribe'),'recovers when transaction ends');
 f=fixture();f.XRPL.req=async()=>{throw Error('timeout')};await f.tape.start();await flush();assert.equal(f.tape._seedNeeded,true);assert.equal(f.tape._seedError,true);assert(f.calls.some(c=>c.command==='subscribe'),'seed error does not block live');
 const oldHandler=f.listeners.transaction;f.tape.stop();f.token({issuer:'new',currency:'TOKEN'});await f.tape.start();await flush();oldHandler({transaction:{hash:'stale'},meta:{}});assert(!f.tape.rows.some(x=>x.hash==='stale'));
 f=fixture();f.document.hidden=true;await f.tape.start();assert.equal(f.calls.length,0,'hidden page stays paused');f.document.hidden=false;f.XRPL._tradePreparing=1;f.intervals[0]();await flush();assert.equal(f.calls.length,0,'trade preparation stays paused');f.XRPL._tradePreparing=0;f.intervals[0]();await flush();assert(f.calls.some(c=>c.r),'visible page resumes history');f.seed({result:{transactions:[{hash:'recent',ts:101,amountXRP:3}]}});await flush();assert(f.tape.rows.some(x=>x.hash==='recent'),'recent trade populates tape');assert.equal(f.tape._seedNeeded,false);
 clearTimeout(deadline);
 console.log('PASS: stalled seed, bounded request, independent subscription, early recovery timer, cached rows without mutation, stop isolation, stale pool, cooldown recovery, seed failure, stale stream callback.');
})().catch(e=>{console.error(e);process.exit(1)});
