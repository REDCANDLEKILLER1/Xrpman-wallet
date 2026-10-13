const fs=require('fs'),vm=require('vm'),assert=require('assert/strict');
const html=fs.readFileSync(process.argv[2]||'index.html','utf8');
function obj(name){const a=html.indexOf('const '+name+' = {'),b=html.indexOf('\n};',a)+3;assert(a>=0&&b>a);return html.slice(a,b)}
function context(extra={}){const nodes={};const c={console,Set,Map,Date,Math,Promise,now:()=>1000000,TK:()=>({issuer:'issuer',currency:'AAA'}),curCode:x=>x,curDisplay:x=>x,isLPCurrency:()=>false,Wallet:{addr:'walletA',_xrpBal:100},App:{tab:'trades'},lsGet:()=>null,lsSet(){},TKSYM:()=> 'AAA',short:x=>x,DBG:{info(){},warn(){}},Chart:{render(){},_xrpUsd:1},fmt:(x,n)=>Number(x).toFixed(n),t:x=>x,$:id=>nodes[id]||(nodes[id]={textContent:'',innerHTML:'',style:{},className:''}),setTimeout:fn=>{queueMicrotask(fn);return 1},clearTimeout(){},setInterval:()=>2,clearInterval(){},...extra};vm.createContext(c);return c}
const flush=async()=>{for(let i=0;i<12;i++)await Promise.resolve()};
(async()=>{
for(const m of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi))if(m[1].trim())new vm.Script(m[1]);
// The actual AMM scanner must publish its first page while its second request remains pending.
let calls=0,redraws=0,second;const d=context({XRPL:{req:async q=>{assert.equal(q.limit,100);calls++;return calls===1?{result:{transactions:[{hash:'trade',ts:100,priceXRP:2,amountXRP:4,amountTok:2}],marker:'next'}}:new Promise(r=>second=r)}},Chart:{render(){redraws++}}});
vm.runInContext(obj('Data')+';globalThis.data=Data',d);d.data.getPool=async()=>({account:'pool'});d.data.parseTxList=x=>x;
const scan=d.data.ammTrades();await flush();assert.equal(calls,2);assert.equal(d.data._ammtr_pool?.data?.length,1,'first-page trades must be visible while next page waits');assert.equal(redraws,1);assert(d.data._scan_pool);second({result:{transactions:[]}});await scan;assert.equal(d.data._scan_pool,false);
console.log('PASS first-page chart history published before stalled second page; natural completion preserved');
// Portfolio must render known balances without waiting for prices, then reject stale wallet results.
const p=context();vm.runInContext(obj('Portfolio')+';globalThis.pf=Portfolio',p);const pf=p.pf;let resolvePrice,paints=0;
pf._priceXRP=()=>new Promise(r=>resolvePrice=r);pf._renderPositions=()=>paints++;pf._applyGrandTotal=()=>{};
const snap=pf._snapshot('walletA',[{account:'issuer',currency:'AAA',balance:'12'}]);assert.equal(paints,1);assert.equal(pf._positions[0].balance,12);assert.equal(p.$('pfTotalXRP').textContent,'Valuing holdings…');resolvePrice(2);await snap;assert.equal(pf._positions[0].value,24);assert.equal(pf._total,124);assert.equal(pf._valuationPending,false);
const stale=pf._snapshot('walletA',[{account:'issuer',currency:'AAA',balance:'50'}]);p.Wallet.addr='walletB';pf._positions=[{issuer:'B',code:'BBB'}];resolvePrice(99);await stale;assert.equal(pf._positions[0].issuer,'B');
console.log('PASS portfolio holdings render before pricing, value correctly after pricing, and stale wallet response cannot overwrite current positions');
// Tape reuses chart-owned history without a duplicate request, then seeds if no scan is running.
let reads=0;const t=context({XRPL:{shouldDeferBackground:()=>false,req:async()=>{reads++;return {result:{transactions:[]}}}},Data:{_scan_pool:true,_poolByToken:{'issuer|AAA':{pool:{account:'pool'}}},_ammtr_pool:{data:[Object.freeze({hash:'trade',ts:100,amountXRP:4,amountTok:2})]},parseTxList:()=>[]}});
vm.runInContext(obj('Tape')+';globalThis.tape=Tape',t);Object.assign(t.tape,{_started:true,_key:'issuer|AAA',_code:'AAA',_acct:'pool',_run:1,_accts:['pool'],_seen:new Set(),_alerted:new Set()});t.tape._paint=()=>{};await t.tape._seed();assert.equal(reads,0);assert.equal(t.tape.rows.length,1);assert.equal(t.Data._ammtr_pool.data[0]._seq,undefined);t.Data._scan_pool=false;await t.tape._seed();assert.equal(reads,1);
assert(html.includes('.tape-body{max-height:152px;overflow-y:auto;'));assert(html.includes('const keep = host.scrollTop;'));assert(html.includes('host.scrollTop = keep;'));
console.log('PASS tape reuses active scan without extra RPC, preserves shared records, and retains existing scroll container/position');
})().catch(e=>{console.error(e);process.exitCode=1});
