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
  TK:()=>c.token,curCode:x=>x,short:x=>x,t:x=>x,I18N:{t:x=>x},fmt:String,toast:(...x)=>logs.push(x),
  lsGet:(k,d)=>storage[k]||d,lsSet:(k,v)=>storage[k]=v,TF_SEC:{'1m':60,'5m':300,'15m':900,'1h':3600,'6h':21600,'24h':86400,'7d':604800},
  DBG:Object.fromEntries(['info','warn','error'].map(k=>[k,(...x)=>logs.push(x)])),
  XRPL:{shouldDeferBackground:()=>true,req:never},Wallet:{addr:'wallet-A',walletType:'local',refresh(){},signAndSubmit:never},Xaman:{newCid:()=>''},LocalAdapter:{signSubmitBatch:never},LightweightCharts:{},App:{tab:'trades'},Cockpit:{onChartRendered(){}},Alerts:{check(){}},
 });
 c.token={issuer:'issuer-A',currency:'TOK'};c.Data={_poolFallback:()=>null,ohlc:async()=>[],spotXRP:never,getPool:never,ammTrades:never,freshenFront:never,accountTrades:never};
 vm.runInContext(source.slice(source.indexOf('const Chart = {'),source.indexOf('const Adapters = {'))+'\nglobalThis.Chart=Chart;',c);
 vm.runInContext(source.slice(source.indexOf('const Adapters = {'),source.indexOf('const Intel = {'))+'\nglobalThis.Adapters=Adapters;',c);
 vm.runInContext(source.slice(source.indexOf('const LimitUI = {'),source.indexOf('const Swap = {'))+'\nglobalThis.LimitUI=LimitUI;',c);
 const series={setData:d=>c.drawn=d,update:d=>c.lastUpdate=d,seriesType:()=>c.Chart.type==='line'?'Line':'Candlestick',applyOptions(){},setMarkers(){},createPriceLine:opts=>{const line={...opts,applyOptions:o=>Object.assign(line,o)};c.lastLine=line;return line;},removePriceLine(){}};
 const scale={applyOptions(){},setVisibleLogicalRange(){},fitContent(){}};
 c.Chart.ensure=()=>{c.Chart.inst={applyOptions(){},priceScale:()=>scale,timeScale:()=>scale,removeSeries(){},addCandlestickSeries:()=>series,addLineSeries:()=>series,addHistogramSeries:()=>({...series,priceScale:()=>scale,setData:d=>c.volumes=d})};};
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

test('a stalled provider releases the spinner at nine seconds and later real candles can refresh',async()=>{
 const c=context();let resolve;c.Data.ohlc=()=>new Promise(r=>resolve=r);c.Data._poolFallback=()=>({price:1});c.Chart.tf='1m';const p=c.Chart.render();await flush();c.fire(9000);await p;assert.equal(c.Chart._renderBusy,false);assert.equal(c.Chart._candleSource,'demo');assert.equal(c.drawn[1].time-c.drawn[0].time,60);assert.match(c.el('lowact').textContent,/last known price/);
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


// Price presentation uses the chart's last value; live quotes still feed alerts and trading.
function priceContext(){
 const c=context();c.Data.ohlc=async()=>candles();c.Data.spotXRP=async()=>({price:1.004,src:'AMM'});
 const start=source.indexOf('  async refreshHeaderPrice() {'),end=source.indexOf('  async refreshHeaderChange() {',start);
 Object.assign(c.App,vm.runInContext('({'+source.slice(start,end)+'})',c));
 c.alerts=[];c.Alerts.check=p=>c.alerts.push(p);return c;
}
test('header matches rendered candle and Last line even when pool quote differs',async()=>{
 const c=priceContext();await c.App.refreshHeaderPrice();await c.Chart.render();
 assert.equal(c.el('hdrPrice').textContent,'1.0000 XRP');assert.equal(c.el('ckptPrice').textContent,'1.0000 XRP');assert.equal(c.lastLine.price,1);assert.equal(c.el('hdrPriceKind').textContent,'Last');
 await c.App.refreshHeaderPrice();assert.equal(c.el('hdrPrice').textContent,'1.0000 XRP');assert.equal(c.alerts.at(-1),1.004);
});
test('header reuses the series formatter, including its exact precision',async()=>{
 const c=priceContext();await c.Chart.render();c.Chart.series.priceFormatter=()=>({format:p=>'formatted:'+p.toFixed(7)});c.Chart.syncHeaderPrice();assert.equal(c.el('hdrPrice').textContent,'formatted:1.0000000 XRP');
});
test('all timeframes and line/candle views use their displayed last close',async()=>{
 for(const tf of ['1m','5m','15m','1h','6h','24h','7d'])for(const type of ['candle','line']){
  const c=priceContext();c.Chart.tf=tf;c.Chart.type=type;c.Data.ohlc=async()=>candles(c.TF_SEC[tf]);await c.Chart.render();await c.App.refreshHeaderPrice();assert.equal(c.el('hdrPrice').textContent,'1.0000 XRP',tf+' '+type);assert.equal(c.lastLine.price,1);
 }
});
test('USD and market-cap headers use the same converted values as the series',async()=>{
 for(const [pair,metric,expected,label] of [['XRP','price','1.0000 XRP','Last'],['USD','price','$1.5000','Last'],['XRP','mcap','1000.0000 XRP','Last MC'],['USD','mcap','$1500.0000','Last MC']]){
  const c=priceContext();c.Chart.pair=pair;c.Chart.metric=metric;c.Chart._xrpUsd=1.5;c.Chart._supply=1000;await c.Chart.render();await c.App.refreshHeaderPrice();assert.equal(c.el('hdrPrice').textContent,expected);assert.equal(c.el('hdrPriceKind').textContent,label);assert.equal(c.lastLine.price,c.Chart._rows.at(-1).close);
 }
});
test('missing conversion data never labels raw XRP candles as USD or market cap',async()=>{
 const c=priceContext();c.Chart.pair='USD';c.Chart.metric='mcap';await c.Chart.render();assert.equal(c.el('hdrPrice').textContent,'1.0000 XRP');assert.equal(c.el('hdrPriceKind').textContent,'Last');
});
test('a quote-only tick cannot change last traded price or fabricate a price move',async()=>{
 const c=priceContext();await c.Chart.render();c.XRPL.shouldDeferBackground=()=>false;c.XRPL._readDeadline=p=>p;await c.Chart._liveTick();assert.equal(c.el('hdrPrice').textContent,'1.0000 XRP');assert.equal(c.Chart._rows.at(-1).close,1);assert.equal(c.lastLine.price,1);assert.equal(c.alerts.at(-1),1.004);
});
test('a real live fill updates candle, price line, and both headers together',async()=>{
 const c=priceContext();await c.Chart.render();c.XRPL.shouldDeferBackground=()=>false;c.XRPL._readDeadline=p=>p;c.Tape={_started:true,_key:'issuer-A|TOK',rows:[{ts:c.now(),priceXRP:1.002,amountXRP:2}]};await c.Chart._liveTick();assert.equal(c.lastUpdate.close,1.002);assert.equal(c.lastLine.price,1.002);assert.equal(c.el('hdrPrice').textContent,'1.0020 XRP');assert.equal(c.el('ckptPrice').textContent,'1.0020 XRP');
});
test('live trades retain the displayed USD conversion until the whole chart refreshes',async()=>{
 const c=priceContext();c.Chart.pair='USD';c.Chart.metric='mcap';c.Chart._xrpUsd=1.5;c.Chart._supply=1000;await c.Chart.render();c.Chart._xrpUsd=1.6;c.Chart._supply=2000;c.XRPL.shouldDeferBackground=()=>false;c.XRPL._readDeadline=p=>p;c.Tape={_started:true,_key:'issuer-A|TOK',rows:[{ts:c.now(),priceXRP:1.002,amountXRP:2}]};await c.Chart._liveTick();assert.equal(c.Chart._rows.at(-1).close,1503);assert.equal(c.lastLine.price,1503);assert.equal(c.el('hdrPrice').textContent,'$1503.0000');
 await c.Chart.render();assert.equal(c.el('hdrPrice').textContent,'$3200.0000');
});
test('demo fallback is explicitly Reference rather than a last executed trade',async()=>{
 const c=priceContext();c.Data.ohlc=async()=>[];c.Data._poolFallback=()=>({price:1});await c.Chart.render();assert.equal(c.Chart._candleSource,'demo');assert.equal(c.el('hdrPriceKind').textContent,'Reference');assert.equal(c.lastLine.title,'Reference');
});
test('a failed quote refresh does not erase a valid chart price',async()=>{
 const c=priceContext();await c.Chart.render();c.Data.spotXRP=async()=>null;await c.App.refreshHeaderPrice();assert.equal(c.el('hdrPrice').textContent,'1.0000 XRP');
});
test('without chart data a spot value is explicitly labeled Quote',async()=>{
 const c=priceContext();await c.App.refreshHeaderPrice();assert.equal(c.el('hdrPrice').textContent,'1.004 XRP');assert.equal(c.el('hdrPriceKind').textContent,'Quote');
});
test('old-token and out-of-order header requests cannot overwrite current quote or trigger old alerts',async()=>{
 const c=priceContext();let oldResolve;c.Data.spotXRP=()=>new Promise(r=>oldResolve=r);const old=c.App.refreshHeaderPrice();c.token={issuer:'issuer-B',currency:'NEW'};c.Data.spotXRP=async()=>({price:2,src:'DEX'});await c.App.refreshHeaderPrice();oldResolve({price:1,src:'AMM'});await old;assert.equal(c.el('hdrPrice').textContent,'2 XRP');assert.deepEqual(c.alerts,[2]);
 let firstResolve;c.Data.spotXRP=()=>new Promise(r=>firstResolve=r);const first=c.App.refreshHeaderPrice();c.Data.spotXRP=async()=>({price:3,src:'DEX'});await c.App.refreshHeaderPrice();firstResolve({price:2.5,src:'DEX'});await first;assert.equal(c.el('hdrPrice').textContent,'3 XRP');assert.deepEqual(c.alerts,[2,3]);
});
test('switching tokens clears a previous chart price even before new data arrives',async()=>{
 const c=priceContext();await c.Chart.render();c.token={issuer:'issuer-B',currency:'NEW'};c.Chart.syncHeaderPrice();assert.equal(c.el('hdrPrice').textContent,'—');
});
test('leaving chart mode restores the separately labeled current market quote',async()=>{
 const c=priceContext();await c.Chart.render();await c.App.refreshHeaderPrice();c.document.body.classList.contains=()=>false;c.Chart.syncHeaderPrice();assert.equal(c.el('hdrPrice').textContent,'1.004 XRP');assert.equal(c.el('hdrPriceKind').textContent,'Quote');
});

// Reproduce the October 9 device log: exact currency identity, cold caches,
// primary provider failures, short daily history, and rapid chart switches.
function historyContext(){
 const c=context();
 vm.runInContext(source.slice(source.indexOf('function curCode(c)'),source.indexOf('function curDisplay(c)')),c);
 vm.runInContext(source.slice(source.indexOf('const Data = {'),source.indexOf('const App = {'))+'\nglobalThis.Data=Data;',c);
 const canon=source.match(/function curCanon\(c\) \{[^\n]+/);if(canon)vm.runInContext(canon[0],c);
 const d=c.Data;d._fetchOHLC=async()=>null;d._fetchOTD=async()=>null;d._poolFallback=()=>null;
 return {c,d};
}
const xrpmanToken={issuer:'rpCB8upQziQR6P5YbHnZZAqqTMePQ8pCTR',currency:'$XRPMAN'};
const xmemeToken={issuer:'r4UPddYeGeZgDhSGPkooURsQtmGda4oYQW',currency:'XMEME'};
function geckoResponse(rows){return {ok:true,json:async()=>({data:{attributes:{ohlcv_list:rows.map(r=>[r.time,r.open,r.high,r.low,r.close,r.volume])}}})};}
test('featured XMEME uses the ledger code without a display dollar sign',()=>{
 const {c}=historyContext();c.LOGO_XMEME='';c.LOGO_XRPMAN='';const a=source.indexOf('const FEATURED_EXTRA ='),b=source.indexOf('let ACTIVE_TOKEN',a);
 const featured=vm.runInContext(source.slice(a,b)+'\nFEATURED_EXTRA;',c);assert.equal(featured.find(t=>t.issuer===xmemeToken.issuer).currency,'XMEME');
});
test('Gecko preserves dollar-prefixed, hex, and standard ledger currency identities',async()=>{
 for(const [currency,expected] of [['$XRPMAN','245852504D414E00000000000000000000000000'],['245852504D414E00000000000000000000000000','245852504D414E00000000000000000000000000'],['XMEME','584D454D45000000000000000000000000000000'],['V4X','V4X']]){
  const {c,d}=historyContext();c.token={issuer:'issuer-A',currency};let url;c.fetch=async u=>{url=u;return geckoResponse(candles(86400));};assert((await d._fetchGecko('24h')).length);assert(url.includes('/'+expected+'.issuer-A_XRP/ohlcv/day?'));
 }
});
test('cold 1m, 5m and 15m charts recover through Gecko when primary APIs fail',async()=>{
 for(const [tf,aggregate] of [['1m',1],['5m',5],['15m',15]]){
  const {c,d}=historyContext();c.token=xmemeToken;let url;c.fetch=async u=>{url=u;return geckoResponse(candles(c.TF_SEC[tf]));};d._fetchOHLC=async()=>{throw new Error('HTTP 404');};d._fetchOTD=async()=>{throw new Error('Failed to fetch');};
  const out=await d.ohlc(tf);assert.equal(out.length,25,tf);assert.equal(out[1].time-out[0].time,c.TF_SEC[tf]);assert(url.includes('/584D454D45000000000000000000000000000000.'+xmemeToken.issuer+'_XRP/ohlcv/minute?aggregate='+aggregate+'&'));assert.equal(d._ohlcDiag.gecko,25);
 }
});
test('XRPMan thin daily/weekly charts recover deep history using its actual dollar currency',async()=>{
 const {c,d}=historyContext();c.token=xrpmanToken;let fetches=0;d._fetchOHLC=async()=>candles(86400).slice(-2);
 const daily=Array.from({length:183},(_,i)=>({...candles()[0],time:1775606400+i*86400}));c.fetch=async u=>{fetches++;assert(u.includes('/245852504D414E00000000000000000000000000.'));return geckoResponse(daily);};
 assert.equal((await d.ohlc('24h')).length,183);assert((await d.ohlc('7d')).length>=26);assert.equal(fetches,1);
});
test('XRPMan rejects mislabeled 5m history and recovers six-hour candles from Gecko',async()=>{
 const {c,d}=historyContext();c.token=xrpmanToken;d._fetchOHLC=async()=>candles(300);c.fetch=async()=>geckoResponse(hourly(96));const out=await d.ohlc('6h');assert.equal(out.length,16);assert(out.every(r=>r.time%21600===0));
});
test('daily and weekly switches share one pending Gecko request and clear it after completion',async()=>{
 const {c,d}=historyContext();let resolve,fetches=0;c.fetch=()=>{fetches++;return new Promise(r=>resolve=r);};const a=d._fetchGecko('24h'),b=d._fetchGecko('7d');assert.equal(fetches,1);resolve(geckoResponse(candles(86400)));const [x,y]=await Promise.all([a,b]);assert.equal(x,y);assert.equal(Object.keys(d._gtPending).length,0);assert.equal(await d._fetchGecko('7d'),x);assert.equal(fetches,1);
});
test('Gecko failures clear pending requests so a later retry can recover',async()=>{
 const {c,d}=historyContext();c.fetch=async()=>{throw new Error('Failed to fetch');};assert.equal(await d._fetchGecko('5m'),null);assert.equal(Object.keys(d._gtPending).length,0);c.fetch=async()=>geckoResponse(candles(300));assert.equal((await d._fetchGecko('5m')).length,25);
});
test('Gecko rate limits preserve same-token history and never reuse it for another token',async()=>{
 const {c,d}=historyContext();let calls=0;c.fetch=async()=>{calls++;return geckoResponse(candles(300));};const first=await d._fetchGecko('5m');c.advance(46000);c.fetch=async()=>{calls++;return {ok:false,status:429};};assert.equal(await d._fetchGecko('5m'),first);assert.equal(await d._fetchGecko('5m'),first);c.token={issuer:'issuer-B',currency:'NEW'};assert.equal(await d._fetchGecko('5m'),null);assert.equal(calls,2);
});
test('healthy primary intraday history does not spend extra fallback requests',async()=>{
 const {c,d}=historyContext();let requests=0;d._fetchOHLC=async()=>candles(60);c.fetch=async()=>{requests++;throw Error('unexpected');};assert.equal((await d.ohlc('1m')).length,25);assert.equal(requests,0);
});
test('rapid token switching drops a late fallback and retains the current chart and header',async()=>{
 const {c,d}=historyContext();let resolve;const firstCurrency=c.token.currency;c.Chart.tf='5m';c.fetch=()=>new Promise(r=>resolve=r);const old=c.Chart.render();await flush();
 c.token={issuer:'issuer-B',currency:'NEW'};d._fetchOHLC=async()=>candles(300).map(r=>({...r,open:2,high:2,low:2,close:2}));await c.Chart.render();await flush();assert.equal(c.Chart._rows.at(-1).close,2);assert.equal(c.el('hdrPrice').textContent,'2.0000 XRP');
 resolve(geckoResponse(candles(300)));await old;await flush();assert.equal(c.Chart._rows.at(-1).close,2);assert.equal(c.el('hdrPrice').textContent,'2.0000 XRP');assert(Object.keys(d._gtCache).some(k=>k.startsWith(firstCurrency+'.issuer-A_XRP')));
});


test('rich recent daily history is extended back to launch without replacing provider candles',async()=>{
 const c=context(),start=1737417600,day=86400;
 const old=Array.from({length:600},(_,i)=>({time:start+i*day,open:1,high:1,low:1,close:1,volume:1}));
 const recent=old.slice(-183).map(x=>({...x,open:1.1,high:1.1,low:1.1,close:1.1}));
 c.Data.ohlc=async()=>recent;c.Data._poolByToken={'issuer-A|TOK':{pool:{account:'pool'}}};c.Data._ammtr_pool={data:[{}]};c.Adapters.loadChartCandlesFromTxHistory=async()=>old;
 const out=await c.Chart._computeCandles('24h',{token:c.token});assert.equal(out.data[0].time,start);assert.equal(out.data.find(x=>x.time===recent[0].time).close,1.1);assert.equal(out.src,'merged');assert(out.data.length>=600);
});
function scanContext(){
 const {c,d}=historyContext();const pool={account:'pool',_tkey:'issuer-A|TOK',price:1};d.getPool=async()=>pool;d._poolFallback=()=>pool;d.freshenFront=async(a,t)=>t;c.TKSYM=()=>'$TOK';c.XRPL.shouldDeferBackground=()=>false;
 d.parseTxList=rows=>rows;c.renders=0;c.Chart.render=()=>{c.renders++;};return {c,d};
}
const historyTrade=(hash,ts)=>({hash,ts,priceXRP:1,amountXRP:1,amountTok:1,side:'buy',maker:'maker'});
test('a failed first history page remains retryable and recovers after cooldown',async()=>{
 const {c,d}=scanContext();c.XRPL.req=async()=>{throw Error('too much load');};await d.ammTrades();assert.equal(c.storage.ammhist_pool.state,'interrupted');assert.equal(d._scan_pool,false);assert.equal(d._resume_pool.marker,null);
 let calls=0;c.XRPL.req=async q=>{calls++;assert.equal(q.limit,200);return {result:{transactions:[historyTrade('A',1791000000000)]}};};
 await d.ammTrades();assert.equal(calls,0);c.advance(21000);await d.ammTrades();assert.equal(calls,1);assert.equal(c.storage.ammhist_pool.state,'complete');assert.equal(c.storage.ammhist_pool.data.length,1);assert.equal(d._resume_pool,undefined);
});
test('every history page invalidates warm chart caches and publishes progress before completion',async()=>{
 const {c,d}=scanContext();c.Chart._cc={'24h|issuer-A|TOK':{ts:c.now()},'24h|issuer-B|NEW':{ts:c.now()}};
 let calls=0;c.XRPL.req=async()=>{calls++;return {result:{transactions:[historyTrade(String(calls),1791000000000-calls*86400000)],marker:calls===1?{ledger:1}:undefined}};};
 const job=d.ammTrades();await flush();assert.equal(calls,1);assert.equal(d._ammtr_pool.data.length,1);assert.equal(c.Chart._cc['24h|issuer-A|TOK'].ts,0);assert(c.Chart._cc['24h|issuer-B|NEW'].ts>0);assert.equal(c.renders,1);
 c.fire(110);await job;assert.equal(c.storage.ammhist_pool.state,'complete');assert.equal(c.storage.ammhist_pool.data.length,2);
});
test('token switch during pagination retains cursor without redrawing or scanning the new token',async()=>{
 const {c,d}=scanContext();let calls=0;c.XRPL.req=async()=>{calls++;return {result:{transactions:[historyTrade('A',1791000000000)],marker:{ledger:1}}};};
 const job=d.ammTrades();await flush();const renders=c.renders;c.token={issuer:'issuer-B',currency:'NEW'};c.fire(110);await job;assert.equal(calls,1);assert.equal(c.renders,renders);assert.equal(c.storage.ammhist_pool.state,'interrupted');assert.equal(c.storage.ammhist_pool.marker.ledger,1);
});
test('history recovery waits through backpressure, resumes automatically and stops on completion',async()=>{
 const c=context();c.Data._poolFallback=()=>({account:'pool'});let blocked=true,calls=0;c.XRPL.shouldDeferBackground=()=>blocked;c.Data.ammTrades=async()=>{calls++;c.storage.ammhist_pool={state:'complete'};};
 c.Chart._queueHistoryRecovery();c.fire(30000);await flush();assert.equal(calls,0);assert(c.Chart._historyRetryTimer);blocked=false;c.fire(30000);await flush();assert.equal(calls,1);assert.equal(c.Chart._historyRetryTimer,null);
});
test('history recovery is canceled when leaving the chart or switching tokens',async()=>{
 const c=context();let calls=0;c.Data.ammTrades=async()=>{calls++;};c.XRPL.shouldDeferBackground=()=>false;c.Chart._queueHistoryRecovery();c.Chart._teardownTransient();c.fire(30000);await flush();assert.equal(calls,0);
 c.Chart._queueHistoryRecovery();c.token={issuer:'issuer-B',currency:'NEW'};c.fire(30000);await flush();assert.equal(calls,0);
});
test('partial deep history is labeled as incomplete even when it has many candles',async()=>{
 const c=context();c.Chart.tf='24h';c.Data.ohlc=async()=>candles(86400);await c.Chart.render();assert.match(c.el('lowact').textContent,/Older history will resume/);
});
