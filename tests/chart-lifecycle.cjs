const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const html=fs.readFileSync(process.argv[2]||'index.html','utf8');
function object(name){const a=html.indexOf('const '+name+' = {'), b=html.indexOf('\n};',a)+3; assert(a>=0&&b>a);return html.slice(a,b)}
const tick=async()=>{for(let i=0;i<15;i++)await Promise.resolve()};
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject}};
function env(){let tok={issuer:'A',currency:'AAA'},time=1000000;const timers=[],store={},calls=[],logs=[],nodes={};
 const c={console,Set,Map,Date,Math,Promise,now:()=>time,TK:()=>tok,curCode:x=>x,Wallet:{addr:'walletA',_balanceGen:1},App:{tab:'trades'},document:{hidden:false,body:{classList:{contains:()=>true}}},lsGet:(k,d)=>store[k]??d,lsSet:(k,v)=>{store[k]=v},TKSYM:()=>tok.currency,short:x=>x,DBG:{info:s=>logs.push(s),warn:s=>logs.push(s)},Chart:{render:()=>logs.push('redraw'),_cc:{}},setTimeout:(fn,ms)=>{const t={fn,ms};timers.push(t);return t},clearTimeout:t=>{if(t)t.cancel=true},clearInterval(){},setInterval:()=>1,XRPL:{req:q=>{calls.push(q);return Promise.resolve({result:{transactions:[]}})},shouldDeferBackground:()=>false},$:id=>nodes[id]||(nodes[id]={clientHeight:200,classList:{add(){},remove(){},contains:()=>true},textContent:''}),LightweightCharts:{},TF_SEC:{'24h':86400,'7d':604800}};
 vm.createContext(c);vm.runInContext(object('Data')+';globalThis.Data=Data',c);
 c.Data.getPool=async()=>({account:'poolA'});c.Data.parseTxList=x=>x;c.Data.freshenFront=async(a,h)=>h;
 return {c,timers,store,calls,logs,nodes,token:t=>tok=t,advance:n=>time+=n,loadChart(){vm.runInContext(object('Chart')+';globalThis.Chart=Chart',c)},navigate(tab){c.App.tab=tab;c.Data._chartEpoch=(c.Data._chartEpoch||0)+1},async timer(ms){const t=timers.find(t=>!t.cancel&&!t.ran&&t.ms===ms);assert(t,'expected timer '+ms);t.ran=true;t.fn();await tick()}};
}
const trade=(hash,ts)=>({hash,ts,priceXRP:2,amountXRP:4,amountTok:2,side:'buy',maker:'maker'});
(async()=>{
for(const m of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi))if(m[1].trim())new vm.Script(m[1]);
// Leave between pages, retain marker + accepted history, and resume on immediate return.
{const e=env(),{c}=e;c.XRPL.req=async q=>{e.calls.push(q);return {result:{transactions:[trade(q.marker?'second':'first',q.marker?10:20)],...(q.marker?{}:{marker:'m1'})}}};
const job=c.Data.ammTrades();await tick();assert.equal(e.calls.length,1);e.navigate('wallet');await e.timer(110);await job;
assert.equal(e.calls.length,1);assert.equal(e.store.ammhist_poolA.state,'paused');assert.equal(e.store.ammhist_poolA.marker,'m1');assert.equal(e.store.ammhist_poolA.data.length,1);assert.equal(c.Data._scan_poolA,false);
e.navigate('trades');await c.Data.ammTrades();assert.equal(e.calls[1].marker,'m1');assert.equal(e.calls[1].limit,400);assert.equal(e.store.ammhist_poolA.state,'complete');assert.equal(e.store.ammhist_poolA.data.length,2);}
console.log('PASS leave/return: stop next page, preserve marker/history, resume immediately, retain 400-page size');
// An old token's pending response must not parse, render, or invalidate new-token cache.
{const e=env(),d=deferred(),{c}=e;c.XRPL.req=q=>{e.calls.push(q);return d.promise};c.Chart._cc['7d|B|BBB']={ts:123,data:[1]};const job=c.Data.ammTrades();await tick();e.token({issuer:'B',currency:'BBB'});e.navigate('trades');d.resolve({result:{transactions:[trade('late',20)],marker:'wrong'}});await job;
assert.equal(e.store.ammhist_poolA.state,'paused');assert.equal(e.store.ammhist_poolA.data.length,0);assert.equal(e.store.ammhist_poolA.marker,null);assert.equal(c.Chart._cc['7d|B|BBB'].ts,123);assert(!e.logs.includes('redraw'));}
console.log('PASS token switch: late page discarded; new token cache/display untouched');
// Wallet A -> B -> A still retires the old owner via the wallet generation.
{const e=env(),d=deferred(),{c}=e;c.XRPL.req=()=>d.promise;const job=c.Data.ammTrades();await tick();c.Wallet._balanceGen+=2;d.resolve({result:{transactions:[trade('late-wallet',20)]}});await job;assert.equal(e.store.ammhist_poolA.state,'paused');assert.equal(e.store.ammhist_poolA.data.length,0);}
console.log('PASS wallet generation invalidates late history even when address returns to A');
// Leave and return BEFORE the shared request settles: stale read is not cancelled, current chart is nudged.
{const e=env(),d=deferred(),{c}=e;c.XRPL.req=()=>d.promise;const job=c.Data.ammTrades();await tick();e.navigate('wallet');e.navigate('trades');d.resolve({result:{transactions:[trade('late-return',20)],marker:'bad'}});await job;assert.equal(e.store.ammhist_poolA.state,'paused');await e.timer(0);assert(e.logs.includes('redraw'));}
console.log('PASS immediate return while request pending resumes via current-owner redraw');
// Pool lookup cannot attach the old scan to a newly selected token.
{const e=env(),d=deferred(),{c}=e;c.Data.getPool=()=>d.promise;const job=c.Data.ammTrades();e.token({issuer:'B',currency:'BBB'});d.resolve({account:'poolA'});await job;assert.equal(e.calls.length,0);}
// Front catch-up also respects the selection boundary.
{const e=env(),d=deferred(),{c}=e;c.XRPL.req=q=>{e.calls.push(q);return d.promise};const job=c.Data.catchUpFront('poolA',[trade('old',10)],{iss:'A',code:'AAA'});e.navigate('wallet');d.resolve({result:{transactions:[trade('new',20)],marker:'m1'}});assert.equal((await job).length,0);assert.equal(e.calls.length,1);}
console.log('PASS pending pool lookup and front catch-up reject stale selections');
// Real same-issuer token selection retires the owner, while pool currency normalization remains valid.
{const e=env(),{c}=e;const own=c.Data._chartOwner();e.token({issuer:'A',currency:'BBB'});e.navigate('trades');assert.equal(own(),false);}
{const e=env(),{c}=e;c.Data.getPool=async()=>{e.token({issuer:'A',currency:'NORMALIZED'});return {account:'poolA'}};let code;c.Data.parseTxList=(x,ctx)=>{code=ctx.code;return x};await c.Data.ammTrades();assert.equal(e.calls.length,1);assert.equal(code,'NORMALIZED');}
console.log('PASS same-issuer token switch rejected; existing pool currency normalization preserved');
// Reloaded paused state with no marker must not be mistaken for complete/fresh cache.
{const e=env(),{c}=e;e.store.ammhist_poolA={state:'paused',marker:null,ts:1000000,data:[trade('old',10)]};c.Data._ammtr_poolA={ts:1000000,data:e.store.ammhist_poolA.data};await c.Data.ammTrades();assert.equal(e.calls.length,1);assert.equal(e.calls[0].marker,undefined);}
// Actual candle orchestration restarts paused page-one work even when old history is available.
{const e=env(),{c}=e;e.loadChart();e.store.ammhist_poolA={state:'paused',marker:null,data:[trade('old',10)]};c.Data._poolByToken={'A|AAA':{pool:{account:'poolA'}}};c.Data._poolFallback=()=>({price:2});c.Data.ohlc=async()=>null;let resumed=0;c.Data.ammTrades=async()=>{resumed++;return []};c.Adapters={loadChartCandlesFromTxHistory:async()=>[{time:86400,open:2,high:2,low:2,close:2},{time:172800,open:2,high:2,low:2,close:2}]};for(const n of ['_dropSpikeBars','_gapFill','_despike'])c.Chart[n]=r=>r;await c.Chart._computeCandles('24h',{});assert.equal(resumed,1);}
console.log('PASS paused-before-first-page resumes from memory and persisted state through candle orchestration');


// Real candle builder's failure fallback must retain the exact cached series.
{const e=env(),{c}=e;e.loadChart();const ch=c.Chart;ch._cc={'24h|A|AAA':{data:[{time:1,close:2}],ts:1,src:'computed'}};ch._computeCandles=async()=>{throw Error('server overload')};const out=await ch._waitForCandles('24h',{issuer:'A',currency:'AAA'},1);assert.equal(out.data[0].close,2);assert.notEqual(out.data,ch._cc['24h|A|AAA'].data);assert.equal(ch._cc['24h|A|AAA'].data.length,1);}
// Exercise actual _render up to its display commit, before unrelated canvas drawing.
{const e=env(),{c}=e;e.loadChart();const ch=c.Chart;ch.tf='24h';ch._renderGen=1;ch._cc={'24h|A|AAA':{data:[{time:1,close:2}],ts:1,src:'computed'}};ch.ensure=()=>{};ch.inst={applyOptions(){}};let waits=0;ch._waitForCandles=()=>{waits++;return new Promise(()=>{})};const committed=Error('display commit');let source;Object.defineProperty(ch,'_candleSource',{set(v){source=v;throw committed}});await assert.rejects(ch._render(1),e=>e===committed);assert.equal(waits,0,'expired cache must display without waiting');assert.equal(source,'computed');}
console.log('PASS expired candles display immediately; failed refresh returns unchanged cloned cache');
// A pending render cannot commit after a wallet switch.
{const e=env(),{c}=e;e.loadChart();const ch=c.Chart,d=deferred();ch._renderGen=1;ch.ensure=()=>{};ch.inst={applyOptions(){}};ch._waitForCandles=()=>d.promise;const job=ch._render(1);c.Wallet.addr='walletB';c.Wallet._balanceGen++;d.resolve({data:[{time:1,close:2}],src:'live'});await job;assert.equal(ch._candleSource,undefined);assert(e.logs.some(s=>s.includes('stale-drop')));}
console.log('PASS late candle render rejected after wallet change');
// Offscreen cache warming must not continue to the next timeframe.
{const e=env(),{c}=e;e.loadChart();let builds=0;c.Chart._computeCandles=async()=>{builds++};const job=c.Chart.preload();await tick();assert.equal(builds,1);e.navigate('wallet');await e.timer(250);await job;assert.equal(builds,1);}
console.log('PASS timeframe preloading pauses when Charts closes');
})().catch(e=>{console.error(e);process.exitCode=1});
