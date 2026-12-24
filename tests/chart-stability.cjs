// Offline chart/navigation and cancellation tests. No network, keys, or real signing.
// Run: node tests/chart-stability.cjs [path/to/index.html]
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const assert=require('node:assert/strict');const {test}=require('node:test');
const source=fs.readFileSync(process.argv[2]||path.join(__dirname,'..','index.html'),'utf8');
const flush=()=>new Promise(setImmediate),never=()=>new Promise(()=>{});
function context(){
 let time=1791133800000,id=0;const timers=new Map(),els={},storage={},logs=[];
 const el=name=>els[name]||(els[name]={innerHTML:'',textContent:'',disabled:false,dataset:{},style:{},clientHeight:300,clientWidth:400,classList:{add(){},remove(){},toggle(){},contains:()=>true},querySelector:()=>null,querySelectorAll:()=>[]});
 const c=vm.createContext({now:()=>time,Date,console,Map,Set,Promise,Number,Math,JSON,
  setTimeout:(fn,ms)=>{timers.set(++id,{fn,ms});return id;},clearTimeout:id=>timers.delete(id),setInterval:()=>1,clearInterval(){},requestAnimationFrame:fn=>fn(),
  $:el,document:{hidden:false,body:el('body'),querySelectorAll:()=>[],querySelector:()=>null},window:{},
  TK:()=>c.token,curCode:x=>x,curCanon:x=>x,short:x=>x,t:x=>x,I18N:{t:x=>x},fmt:String,toast:(...x)=>logs.push(x),
  lsGet:(k,d)=>storage[k]||d,lsSet:(k,v)=>storage[k]=v,TF_SEC:{'1m':60,'5m':300,'15m':900,'1h':3600,'6h':21600,'24h':86400,'7d':604800},
  DBG:Object.fromEntries(['info','warn','error'].map(k=>[k,(...x)=>logs.push(x)])),
  XRPL:{shouldDeferBackground:()=>true,req:never},Wallet:{addr:'wallet-A',walletType:'local',refresh(){},signAndSubmit:never},Xaman:{newCid:()=>''},LocalAdapter:{signSubmitBatch:never},LightweightCharts:{},App:{tab:'trades'},Cockpit:{onChartRendered(){}},Alerts:{check(){}},
 });
 c.token={issuer:'issuer-A',currency:'TOK'};c.Data={_poolFallback:()=>null,ohlc:async()=>[],spotXRP:never,getPool:never,ammTrades:never,freshenFront:never,accountTrades:never};
 vm.runInContext(source.slice(source.indexOf('const Chart = {'),source.indexOf('const Adapters = {'))+'\nglobalThis.Chart=Chart;',c);
 vm.runInContext(source.slice(source.indexOf('const Adapters = {'),source.indexOf('const Intel = {'))+'\nglobalThis.Adapters=Adapters;',c);
 vm.runInContext(source.slice(source.indexOf('const LimitUI = {'),source.indexOf('const Swap = {'))+'\nglobalThis.LimitUI=LimitUI;',c);
 const series={setData:d=>c.drawn=d,seriesType:()=> 'Candlestick',applyOptions(){},setMarkers(){},createPriceLine:()=>({}),removePriceLine(){}};
 const scale={applyOptions(){},setVisibleLogicalRange(){},fitContent(){}};
 c.Chart.ensure=()=>{c.Chart.inst={applyOptions(){},priceScale:()=>scale,timeScale:()=>scale,removeSeries(){},addCandlestickSeries:()=>series,addLineSeries:()=>series};};
 c.Chart._drawOverlays=()=>{};c.Chart._drawFib=()=>{};c.Chart.startLive=()=>{};
 c.Chart._preloadTok='issuer-A|TOK';
 const bar=el('bar');c.LimitUI._ooRoot={querySelector:s=>s==='.lim-oo-bar'?bar:null,querySelectorAll:()=>[]};c.LimitUI._openTotal=20;c.LimitUI._queue=new Set([1,2]);c.LimitUI._offers={1:{},2:{}};c.LimitUI.loadOpen=()=>{};
 c.storage=storage;c.logs=logs;c.els=els;c.el=el;c.bar=bar;c.timers=timers;c.advance=ms=>time+=ms;c.fire=ms=>{for(const [i,t]of [...timers])if(t.ms===ms){timers.delete(i);t.fn();}};
 return c;
}
const candles=(sec=3600)=>Array.from({length:25},(_,i)=>({time:1791000000+i*sec,open:1,high:1,low:1,close:1,volume:0}));

test('HTTP candles render without waiting for a blocked AMM spot request',async()=>{
 const c=context();c.Data.ohlc=async()=>candles();let finished=false;c.Chart.render().then(()=>finished=true);await flush();assert.equal(finished,true);assert.equal(c.drawn.length,25);assert.equal(c.Chart._renderBusy,false);
});
test('cached ledger candles never await a network front catch-up',async()=>{
 const c=context();c.Data._ammtr_pool={data:[{ts:1791000000000,priceXRP:1},{ts:1791000060000,priceXRP:2}]};let calls=0;c.Data.freshenFront=()=>{calls++;return never();};let result;
 c.Adapters.loadChartCandlesFromTxHistory('1m',{account:'pool',token:c.token,cachedOnly:true}).then(x=>result=x);await flush();assert(result?.length);assert.equal(calls,0);
});
test('switching back to cached timeframe releases an older pending render and drops its late result',async()=>{
 const c=context();let resolve;c.Data.ohlc=()=>new Promise(r=>resolve=r);c.Chart.tf='5m';const old=c.Chart.render();await flush();
 c.Chart._cc={'1h|issuer-A|TOK':{data:candles(),src:'live',ts:c.now()}};c.Chart.tf='1h';await c.Chart.render();await flush();assert.equal(c.Chart._renderBusy,false);assert.equal(c.drawn?.length,25);
 resolve(candles(300));await old;await flush();assert.equal(c.Chart.tf,'1h');assert.equal(c.drawn[1].time-c.drawn[0].time,3600);
});
test('provider outage keeps previously cached real candles, even on forced refresh',async()=>{
 const c=context();c.Data.spotXRP=async()=>({price:1,src:'AMM'});c.Data._poolFallback=()=>({price:1});c.Chart._cc={'5m|issuer-A|TOK':{data:candles(300),src:'live',ts:0}};
 const b=await c.Chart._computeCandles('5m',{token:c.token});assert.equal(b.src,'live');assert.equal(b.data.length,25);assert.equal(b.data[1].time-b.data[0].time,300);
});
test('cancel-all immediately displays a spinner and blocks duplicate taps while reading orders',async()=>{
 const c=context();let queries=0,resolve;c.XRPL.req=()=>{queries++;return new Promise(r=>resolve=r);};const a=c.LimitUI.cancelAll();const b=c.LimitUI.cancelAll();await flush();assert.equal(queries,1);assert.match(c.bar.innerHTML,/btn-spin/);assert.equal(c.LimitUI._busy,true);
 resolve({result:{offers:[]}});await Promise.all([a,b]);assert.equal(c.LimitUI._busy,false);assert.doesNotMatch(c.bar.innerHTML,/btn-spin/);
});
test('queued-cancel spinner survives bar redraw and clears on batch failure',async()=>{
 const c=context();let reject;c.LocalAdapter.signSubmitBatch=()=>new Promise((_,r)=>reject=r);const p=c.LimitUI.cancelQueued();await flush();c.LimitUI._renderBar();assert.match(c.bar.innerHTML,/btn-spin/);assert.match(c.bar.innerHTML,/Stop/);reject(new Error('offline'));await p;assert.equal(c.LimitUI._busy,false);assert.doesNotMatch(c.bar.innerHTML,/btn-spin/);assert.equal(c.LimitUI._queue.size,2);
});

test('a stalled provider releases the spinner at nine seconds into the honest no-data state (no demo bars)',async()=>{
 const c=context();let resolve;c.Data.ohlc=()=>new Promise(r=>resolve=r);c.Data._poolFallback=()=>({price:1});c.Chart.tf='1m';const p=c.Chart.render();await flush();c.fire(9000);await p;assert.equal(c.Chart._renderBusy,false);assert.equal(c.Chart._candleSource,null);assert.ok(Array.isArray(c.Chart._rows)&&c.Chart._rows.length===0);assert.match(c.el('chartNoData').innerHTML,/No chart data available/);assert.match(c.el('chartNoData').innerHTML,/Chart\.retry\(\)/);
 resolve(candles(60));await flush();assert.equal(c.Chart._candleSource,'live');assert.equal(c.drawn.length,25);
});
test('rapid timeframe changes reuse an in-flight build for the same token/timeframe',async()=>{
 const c=context();let calls=0,resolve;c.Data.ohlc=()=>{calls++;return new Promise(r=>resolve=r);};c.Chart.tf='5m';const old=c.Chart.render();await flush();
 c.Chart._cc={'1h|issuer-A|TOK':{data:candles(),src:'live',ts:c.now()}};c.Chart.tf='1h';c.Chart.render();await flush();c.Chart.tf='5m';const latest=c.Chart.render();await flush();assert.equal(calls,1);resolve(candles(300));await Promise.all([old,latest]);await flush();assert.equal(c.Chart._candleSource,'live');assert.equal(c.drawn[1].time-c.drawn[0].time,300);
});
test('leaving the chart cancels its wait; late data cannot paint after navigation',async()=>{
 const c=context();let resolve;c.Data.ohlc=()=>new Promise(r=>resolve=r);const p=c.Chart.render();await flush();c.Chart._teardownTransient();await p;resolve(candles());await flush();assert.equal(c.drawn,undefined);assert.equal(c.Chart._renderBusy,false);
});
test('old-token HTTP completion cannot paint over the newly selected token',async()=>{
 const c=context();let resolve;c.Data.ohlc=()=>new Promise(r=>resolve=r);const p=c.Chart.render();await flush();c.token={issuer:'issuer-B',currency:'NEW'};c.Chart._cc={'1h|issuer-B|NEW':{data:candles().map(x=>({...x,open:2,high:2,low:2,close:2})),src:'live',ts:c.now()}};c.Chart.render();await flush();assert.equal(c.drawn[0].close,2);resolve(candles());await p;await flush();assert.equal(c.drawn[0].close,2);
});
test('cache-only ledger lookup never starts a cold history scan',async()=>{
 const c=context();let calls=0;c.Data.ammTrades=async()=>{calls++;return [];};c.Data.accountTrades=async()=>{calls++;return [];};const out=await c.Adapters.loadChartCandlesFromTxHistory('5m',{account:'empty',token:c.token,cachedOnly:true});assert.equal(out.length,0);assert.equal(calls,0);
});
test('cancel-all clears progress after read failure and never signs',async()=>{
 const c=context();let signs=0;c.LocalAdapter.signSubmitBatch=()=>{signs++;};c.XRPL.req=async()=>{throw new Error('Quote request timed out');};await c.LimitUI.cancelAll();assert.equal(signs,0);assert.equal(c.LimitUI._busy,false);assert.doesNotMatch(c.bar.innerHTML,/btn-spin/);
});
test('stopping cancel-all during preparation or changing wallets prevents signing',async()=>{
 for(const action of ['stop','wallet']){const c=context();let signs=0,resolve;c.LocalAdapter.signSubmitBatch=()=>{signs++;};c.XRPL.req=()=>new Promise(r=>resolve=r);const p=c.LimitUI.cancelAll();if(action==='stop')c.LimitUI._stopCancel=true;else c.Wallet.addr='wallet-B';resolve({result:{offers:[{seq:1},{seq:2}]}});await p;assert.equal(signs,0);assert.equal(c.LimitUI._busy,false);}
});
test('a rejected single cancellation restores its controls',async()=>{
 const c=context();c.Wallet.signAndSubmit=async()=>{throw new Error('declined');};await c.LimitUI.cancel(1);assert.equal(c.LimitUI._busy,false);assert.doesNotMatch(c.bar.innerHTML,/btn-spin/);
});

test('a live-price request finishing after a token switch cannot update the new chart',async()=>{
 const c=context();let resolve,updates=0;c.XRPL.shouldDeferBackground=()=>false;c.XRPL._readDeadline=p=>p;c.Data.spotXRP=()=>new Promise(r=>resolve=r);c.Chart.series={update(){updates++;}};c.Chart._rows=candles();c.Chart._renderGen=1;
 const p=c.Chart._liveTick();await flush();c.token={issuer:'issuer-B',currency:'NEW'};c.Chart._renderGen++;resolve({price:1,src:'AMM'});await p;assert.equal(updates,0);assert.equal(c.Chart._liveBusy,false);assert.equal(c.el('hdrPrice').textContent,'');
});
test('an OHLC request queued behind a new 429 observes backoff before fetching',async()=>{
 const c=context();let release,fetches=0;c.xrpltoKey=()=> 'mock';c.fetch=async()=>{fetches++;};c.xrpltoAuth=()=>({url:'mock',headers:{}});c.CONFIG={ohlcBase:'mock'};
 const start=source.indexOf('  async _fetchOHLC('),end=source.indexOf('  // PRIMARY OHLC source',start);const data=vm.runInContext('({'+source.slice(start,end)+'})',c);
 Object.assign(data,{_ohlcRaw:{},_xrpltoSlot:()=>new Promise(r=>release=r)});const p=data._fetchOHLC('1m',2000);data._xrpltoBackoff=c.now()+8000;release();assert.equal(await p,null);assert.equal(fetches,0);
});

function ohlcContext(){
 const c=context(),a=source.indexOf('  _resampleSixHour(rows) {'),start=a>=0?a:source.indexOf('  _resampleWeekly(rows) {'),end=source.indexOf('  // multi-year high/low',start);
 const d=vm.runInContext('({'+source.slice(start,end)+'})',c);
 const intervalStart=source.indexOf('  _intervalOK(rows, sec) {'),intervalEnd=source.indexOf('  // Serialize xrpl.to',intervalStart);
 Object.assign(d,vm.runInContext('({'+source.slice(intervalStart,intervalEnd)+'})',c),{ohlcCache:{},_ivSec:x=>c.TF_SEC[x]||86400,_fetchOHLC:async()=>null,_fetchOTD:async()=>null,_fetchGecko:async()=>null});
 return {c,d};
}
function hourly(n=96){const t=Math.floor(1791000000/21600)*21600;return Array.from({length:n},(_,i)=>({time:t+i*3600,open:10+i,high:12+i,low:9+i,close:11+i,volume:2}));}
test('6h rollup uses UTC boundaries, first open, extrema, final close and deduplicated volume',()=>{
 const {d}=ohlcContext(),h=hourly(12),out=d._resampleSixHour([...h].reverse().concat(h[0]));assert.equal(out.length,2);assert.deepEqual(JSON.parse(JSON.stringify(out[0])),{time:h[0].time,open:10,high:17,low:9,close:16,volume:12});assert.equal(out[1].time-out[0].time,21600);
});
test('6h rollup rejects misaligned hourly payloads and leaves empty intervals empty',()=>{
 const {d}=ohlcContext();assert.equal(d._resampleSixHour([{...hourly(1)[0],time:hourly(1)[0].time+300}]).length,0);
 const h=hourly(19),out=d._resampleSixHour([h[0],h[18]]);assert.equal(out.length,2);assert.equal(out[1].time-out[0].time,64800);
});
test('6h mismatched primary data falls back to correctly aggregated Gecko hourly candles',async()=>{
 const {d}=ohlcContext();let gecko=0;d._fetchOHLC=async()=>candles(300);d._fetchGecko=async tf=>{gecko++;assert.equal(tf,'1h');return hourly();};
 const out=await d.ohlc('6h');assert.equal(out?.length,16);assert(out.every(x=>x.time%21600===0));assert.equal(gecko,1);assert.equal((await d.ohlc('6h')).length,16);assert.equal(gecko,1);
});
test('valid deep native 6h history remains authoritative without extra fallback calls',async()=>{
 const {d}=ohlcContext();const rows=hourly(9).map((x,i)=>({...x,time:hourly(1)[0].time+i*21600}));d._fetchOHLC=async()=>rows;d._fetchGecko=async()=>{throw new Error('unexpected fallback');};assert.equal(await d.ohlc('6h'),rows);
});
test('6h can reuse same-token hourly cache during Gecko outage without another primary request',async()=>{
 const {c,d}=ohlcContext();let requests=0;d.ohlcCache['1h']={slug:'issuer-A_TOK',data:hourly(),ts:c.now()};d._fetchOHLC=async()=>{requests++;return null;};const out=await d.ohlc('6h');assert.equal(out?.length,16);assert.equal(requests,1);
});
test('6h refuses another token hourly cache and malformed short hourly fallback',async()=>{
 const {d}=ohlcContext();d.ohlcCache['1h']={slug:'issuer-B_OTHER',data:hourly(),ts:0};d._fetchGecko=async()=>hourly(2).map(x=>({...x,time:x.time+300}));assert.equal(await d.ohlc('6h'),null);
});
test('6h rejects wrong 5m or 4h native spacing even in short provider responses',async()=>{
 for(const seconds of [300,14400]){const {d}=ohlcContext();d._fetchOHLC=async()=>hourly(3).map((x,i)=>({...x,time:hourly(1)[0].time+i*seconds}));assert.equal(await d.ohlc('6h'),null);}
});
test('6h rejects old malformed memory and persisted caches',async()=>{
 const {c,d}=ohlcContext(),bad=hourly(3);d.ohlcCache['6h']={slug:'issuer-A_TOK',data:bad,ts:c.now()};c.storage['ohlc_6h_issuer-A_TOK']={data:bad,ts:c.now()};assert.equal(await d.ohlc('6h'),null);
});

test('fresher short series beats a larger stale cache (2026-12-24 realtime regression)',async()=>{
 const c=context();const nowSec=Math.floor(c.now()/1000);
 const stale=Array.from({length:100},(_,i)=>({time:1791000000+i*60,open:1,high:1,low:1,close:1,volume:0}));
 const fresh=Array.from({length:25},(_,i)=>({time:nowSec-(24-i)*60,open:2,high:2,low:2,close:2,volume:1}));
 c.Chart._cc={'1m|issuer-A|TOK':{data:stale,src:'computed',ts:0}};
 c.Data.ohlc=async()=>fresh.map(x=>({...x}));
 const b=await c.Chart._computeCandles('1m',{token:c.token});
 assert.equal(b.data[b.data.length-1].time,fresh[fresh.length-1].time);
 assert.equal(b.data[b.data.length-1].close,2);
 assert.ok(b.data.length>100); // cached depth merged in front, fresh tail kept
});
test('intraday adapter never builds a sparse series from stale-only bank trades',async()=>{
 const c=context();
 c.Data._ammtr_pool={data:[{ts:1791000000000-10*86400000,priceXRP:1,amountXRP:1},{ts:1791000060000-10*86400000,priceXRP:2,amountXRP:1}]};
 const out=await c.Adapters.loadChartCandlesFromTxHistory('1m',{account:'pool',token:c.token,cachedOnly:true});
 assert.equal(out.length,0);
});
test('live tick appends across a stale gap, scrolls to realtime, and is not outlier-rejected',async()=>{
 const c=context();let updated=null,scrolled=false;
 c.XRPL.shouldDeferBackground=()=>false;c.XRPL._readDeadline=p=>p;
 c.Data.pool=null;c.Data.spotXRP=async()=>({price:1.3,src:'AMM'});c.Data.getPool=async()=>{};
 c.Tape={_started:true,_key:'issuer-A|TOK',rows:[{priceXRP:1.3,amountXRP:10,ts:c.now()}]};
 c.Chart.tf='1m';c.Chart._candleSource='live';c.Chart._renderGen=1;
 c.Chart._rows=Array.from({length:12},(_,i)=>({time:1791000000+i*60,open:1,high:1,low:1,close:1,volume:0}));
 c.Chart.series={update:d=>updated=d,priceToCoordinate:()=>150};
 c.Chart.inst={timeScale:()=>({scrollToRealTime:()=>scrolled=true}),priceScale:()=>({applyOptions(){}})};
 await c.Chart._liveTick();
 assert.ok(updated);assert.equal(updated.close,1.3);
 assert.equal(updated.time,Math.floor(Math.floor(c.now()/1000)/60)*60);
 assert.equal(scrolled,true);
});
