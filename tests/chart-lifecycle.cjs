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

// Acceptance: history is measured from pool creation, not from bar count or occupancy.
const POOL = Math.floor(Date.parse('2025-01-21T23:24:50Z') / 1000);
const GECKO = Math.floor(Date.parse('2026-03-23T00:00:00Z') / 1000);
const dayBucket = Math.floor(POOL / 86400) * 86400;
const weekBucket = Math.floor(POOL / 604800) * 604800;
function bars(from, to, sec, close) {
  const start = Math.floor(from / sec) * sec, end = Math.floor(to / sec) * sec, out = [];
  for (let t = start; t <= end; t += sec) out.push({ time: t, open: close, high: close, low: close, close, volume: 1 });
  return out;
}
function oldest(rows) { return rows.reduce((m, c) => c.time < m ? c.time : m, rows[0].time); }
{
  const e = env(), { c } = e; e.loadChart();
  c.Data._poolByToken = { 'A|AAA': { pool: { account: 'poolA', _tkey: 'A|AAA', price: 2 } } };
  c.Data._poolFallback = () => ({ price: 2 });
  c.Data._ammtr_poolA = { data: [{ hash: 'h', ts: POOL * 1000, priceXRP: 2 }], ts: 1 };
  const provider = bars(GECKO, Date.parse('2026-10-13T00:00:00Z') / 1000, 86400, 3);
  const ledger = bars(POOL, Date.parse('2026-10-13T00:00:00Z') / 1000, 86400, 2);
  assert(provider.length >= 40);
  c.Data.ohlc = async () => provider.map(x => ({ ...x }));
  c.Adapters = { loadChartCandlesFromTxHistory: async () => ledger.map(x => ({ ...x })) };
  const out = await c.Chart._computeCandles('24h', { token: { issuer: 'A', currency: 'AAA' } });
  assert.equal(oldest(out.data), dayBucket, 'daily chart must include 2025-01-21');
  const sameDay = out.data.find(x => x.time === Math.floor(GECKO / 86400) * 86400);
  assert.equal(sameDay.close, 3, 'provider candles inside its own window stay authoritative');
  c.Data.ohlc = async () => bars(GECKO, Date.parse('2026-10-13T00:00:00Z') / 1000, 86400, 3);
  c.Adapters = { loadChartCandlesFromTxHistory: async () => [] };
  const kept = await c.Chart._computeCandles('24h', { token: { issuer: 'A', currency: 'AAA' } });
  assert.equal(oldest(kept.data), dayBucket, 'a later short provider fetch must not erase the creation day');
}
{
  const e = env(), { c } = e; e.loadChart();
  c.Data._poolByToken = { 'A|AAA': { pool: { account: 'poolA', _tkey: 'A|AAA', price: 2 } } };
  c.Data._poolFallback = () => ({ price: 2 });
  c.Data._ammtr_poolA = { data: [{ hash: 'h', ts: POOL * 1000, priceXRP: 2 }], ts: 1 };
  const end = Date.parse('2026-10-13T00:00:00Z') / 1000;
  const provider = bars(end - 59 * 604800, end, 604800, 3);
  assert(provider.length >= 40, '7d fixture must be past the 40-bar rule');
  c.Data.ohlc = async () => provider.map(x => ({ ...x }));
  c.Adapters = { loadChartCandlesFromTxHistory: async () => bars(POOL, end, 604800, 2) };
  const out = await c.Chart._computeCandles('7d', { token: { issuer: 'A', currency: 'AAA' } });
  assert.equal(oldest(out.data), weekBucket, 'weekly chart must include the week containing 2025-01-21');
}
{
  const e = env(), { c } = e; e.loadChart();
  c.Data._poolByToken = { 'A|AAA': { pool: { account: 'poolA', _tkey: 'A|AAA', price: 2 } } };
  c.Data._poolFallback = () => ({ price: 2 });
  c.Data._ammtr_poolA = { data: [{ hash: 'h', ts: 1, priceXRP: 2 }], ts: 1 };
  const end = Date.parse('2026-10-13T00:00:00Z') / 1000;
  const provider = bars(GECKO, end, 21600, 3);
  assert(provider.length >= 40);
  c.Data.ohlc = async () => provider.map(x => ({ ...x }));
  c.Adapters = { loadChartCandlesFromTxHistory: async () => bars(POOL, end, 21600, 2) };
  const out = await c.Chart._computeCandles('6h', { token: { issuer: 'A', currency: 'AAA' } });
  assert.equal(oldest(out.data), oldest(provider), '6h still does not prepend older ledger bars onto a rich provider');
}
console.log('PASS 24h reaches 2025-01-21 and 7d includes its week; 6h rich series unchanged');

// A refresh that starts 31 days later, or has the same bar count but a later start, must not drop creation.
{
  const end = dayBucket + 399 * 86400;
  const later = dayBucket + 31 * 86400;
  const e = env(), { c } = e; e.loadChart();
  c.Data._poolByToken = { 'A|AAA': { pool: { account: 'poolA', _tkey: 'A|AAA', price: 2 } } };
  c.Data._poolFallback = () => ({ price: 2 });
  c.Data._ammtr_poolA = { data: [{ hash: 'h', ts: POOL * 1000, priceXRP: 2 }], ts: 1 };
  c.Adapters = { loadChartCandlesFromTxHistory: async () => [] };
  c.Data.ohlc = async () => bars(dayBucket, end, 86400, 2);
  const first = await c.Chart._computeCandles('24h', { token: { issuer: 'A', currency: 'AAA' } });
  assert.equal(oldest(first.data), dayBucket);
  const full = first.data.length;
  c.Data.ohlc = async () => bars(later, end, 86400, 5);
  const slid = await c.Chart._computeCandles('24h', { token: { issuer: 'A', currency: 'AAA' } });
  assert(slid.data.length > full * 0.6, 'this loss is inside the old 60% count guard');
  assert.equal(oldest(slid.data), dayBucket, 'daily chart must still include 2025-01-21');
  assert.equal(slid.data.find(x => x.time === dayBucket).close, 2);
  assert.equal(slid.data.find(x => x.time === later).close, 5, 'fresh provider candle inside the new window is kept');
  const n = full;
  const shift = later;
  const shiftEnd = shift + (n - 1) * 86400;
  c.Data.ohlc = async () => bars(shift, shiftEnd, 86400, 7);
  const equal = await c.Chart._computeCandles('24h', { token: { issuer: 'A', currency: 'AAA' } });
  assert.equal(equal.data.filter(x => !x.synthetic).length >= n, true);
  const freshCount = bars(shift, shiftEnd, 86400, 7).length;
  assert.equal(freshCount, n);
  assert.equal(oldest(equal.data), dayBucket, 'equal-count daily refresh must not move the start forward');
  assert.equal(equal.data.find(x => x.time === shiftEnd).close, 7);
  assert.equal(equal.data.find(x => x.time === shift).close, 7);
}
{
  const end = weekBucket + 79 * 604800;
  const later = Math.floor((weekBucket + 31 * 86400) / 604800) * 604800;
  assert(later > weekBucket);
  const e = env(), { c } = e; e.loadChart();
  c.Data._poolByToken = { 'A|AAA': { pool: { account: 'poolA', _tkey: 'A|AAA', price: 2 } } };
  c.Data._poolFallback = () => ({ price: 2 });
  c.Data._ammtr_poolA = { data: [{ hash: 'h', ts: POOL * 1000, priceXRP: 2 }], ts: 1 };
  c.Adapters = { loadChartCandlesFromTxHistory: async () => [] };
  c.Data.ohlc = async () => bars(weekBucket, end, 604800, 2);
  const first = await c.Chart._computeCandles('7d', { token: { issuer: 'A', currency: 'AAA' } });
  assert.equal(oldest(first.data), weekBucket);
  c.Data.ohlc = async () => bars(later, end, 604800, 5);
  const slid = await c.Chart._computeCandles('7d', { token: { issuer: 'A', currency: 'AAA' } });
  assert(slid.data.length > first.data.length * 0.6);
  assert.equal(oldest(slid.data), weekBucket, 'weekly chart must keep the week containing 2025-01-21');
  assert.equal(slid.data.find(x => x.time === later).close, 5);
  const n = first.data.length;
  const shiftEnd = later + (n - 1) * 604800;
  c.Data.ohlc = async () => bars(later, shiftEnd, 604800, 7);
  const equal = await c.Chart._computeCandles('7d', { token: { issuer: 'A', currency: 'AAA' } });
  assert.equal(bars(later, shiftEnd, 604800, 7).length, n);
  assert.equal(oldest(equal.data), weekBucket, 'equal-count weekly refresh must not move the start forward');
  assert.equal(equal.data.find(x => x.time === shiftEnd).close, 7);
}
{
  const sec = 21600, n = 80, start = Math.floor(Date.parse('2026-03-23T00:00:00Z') / 1000 / sec) * sec;
  const later = Math.floor((start + 31 * 86400) / sec) * sec;
  const e = env(), { c } = e; e.loadChart();
  c.Data._poolByToken = { 'A|AAA': { pool: { account: 'poolA', _tkey: 'A|AAA', price: 2 } } };
  c.Data._poolFallback = () => ({ price: 2 });
  c.Data._ammtr_poolA = { data: [{ hash: 'h', ts: 1, priceXRP: 2 }], ts: 1 };
  c.Adapters = { loadChartCandlesFromTxHistory: async () => [] };
  c.Data.ohlc = async () => bars(start, start + (n - 1) * sec, sec, 2);
  await c.Chart._computeCandles('6h', { token: { issuer: 'A', currency: 'AAA' } });
  c.Data.ohlc = async () => bars(later, later + (n - 1) * sec, sec, 5);
  const out = await c.Chart._computeCandles('6h', { token: { issuer: 'A', currency: 'AAA' } });
  assert.equal(oldest(out.data), later, '6h still follows the count guard and may move forward');
}
console.log('PASS a later 24h/7d window keeps creation; equal-count shift does too; 6h unchanged');

// Resume waits for Charts and for cooldown, then continues with the saved marker and the existing page size.
{
  const e = env(), { c } = e;
  c.XRPL.req = async q => { e.calls.push(q); return { result: { transactions: [trade(q.marker || 'first', q.marker ? 10 : 20)], ...(q.marker ? {} : { marker: 'm1' }) } }; };
  const job = c.Data.ammTrades(); await tick(); e.navigate('wallet'); await e.timer(110); await job;
  assert.equal(e.calls.length, 1);
  c.Data._poolByToken = { 'A|AAA': { pool: { account: 'poolA', _tkey: 'A|AAA' } } };
  c.Data.resumePausedScan();
  assert.equal(e.calls.length, 1);
  assert.equal(e.timers.some(t => !t.cancel && t.ms === 1000), false, 'offscreen pause must not arm a resume');
  e.navigate('trades');
  c.XRPL.shouldDeferBackground = () => true;
  c.Data.resumePausedScan();
  assert.equal(e.calls.length, 1);
  c.XRPL.shouldDeferBackground = () => false;
  await e.timer(1000);
  assert.equal(e.calls.at(-1).marker, 'm1');
  assert.equal(e.calls.at(-1).limit, 400);
}
console.log('PASS paused scan resumes itself when Charts is active and cooldown clears');

// Gecko uses the resolved AMM currency and does not strip $.
{
  const boot = {}; vm.createContext(boot);
  const src = html.slice(html.indexOf('function curCode('), html.indexOf('function tokPrec('));
  vm.runInContext(src + 'this.curCode=curCode;this.curCanon=curCanon;', boot);
  const iss = 'rpCB8upQziQR6P5YbHnZZAqqTMePQ8pCTR';
  const resolved = boot.curCode('$XRPMAN'), stripped = boot.curCanon('$XRPMAN');
  assert.notEqual(resolved, stripped);
  const e = env(), { c } = e;
  c.curCode = boot.curCode; c.curCanon = boot.curCanon; c.encodeURIComponent = encodeURIComponent;
  c.AbortSignal = { timeout() {} };
  let seen = null; c.fetch = async url => { seen = String(url); return { ok: false, status: 404 }; };
  e.token({ issuer: iss, currency: '$XRPMAN' });
  await c.Data._fetchGecko('24h');
  assert(seen.includes(resolved + '.' + iss), seen);
  assert(!seen.includes(stripped), seen);
  seen = null;
  e.token({ issuer: iss, currency: 'XRPMAN' });
  c.Data.pool = { _tkey: iss + '|' + resolved, account: 'pool' };
  await c.Data._fetchGecko('24h');
  assert(seen.includes(resolved + '.' + iss), seen);
  assert(!seen.includes(stripped), seen);
}
console.log('PASS Gecko lookup keeps the resolved $XRPMAN currency');
})().catch(e=>{console.error(e);process.exitCode=1});
