// PR #55 Ticket 4 — no synthetic demo candles in production.
// When every chart source fails, production must show persisted REAL candles with a stale
// label, or an honest no-data state — never 31 flat fabricated bars. Synthetic bars exist
// only behind the explicit demo flag (?demo=1 / localStorage xrpl_demo=1), clearly labeled.
// Read-only VM-slice tests — never signs or submits.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const assert = require('node:assert/strict'), { test } = require('node:test');
const source = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'index.html'), 'utf8');
const flush = () => new Promise(setImmediate);
const never = () => new Promise(() => {});

function context() {
  let time = 1791133800000, id = 0;
  const timers = new Map(), els = {}, storage = {}, logs = [];
  const el = name => els[name] || (els[name] = { innerHTML: '', textContent: '', disabled: false, dataset: {}, style: {}, clientHeight: 300, clientWidth: 400, classList: { add() {}, remove() {}, toggle() {}, contains: () => true }, querySelector: () => null, querySelectorAll: () => [] });
  const c = vm.createContext({ now: () => time, Date, console, Map, Set, Promise, Number, Math, JSON,
    setTimeout: (fn, ms) => { timers.set(++id, { fn, ms }); return id; }, clearTimeout: i => timers.delete(i), setInterval: () => 1, clearInterval() {}, requestAnimationFrame: fn => fn(),
    $: el, document: { hidden: false, body: el('body'), querySelectorAll: () => [], querySelector: () => null }, window: {},
    location: { search: '' },
    TK: () => c.token, curCode: x => x, curCanon: x => x, short: x => x, t: x => x, I18N: { t: x => x }, fmt: String, toast: (...x) => logs.push(x),
    lsGet: (k, d) => (k in storage ? storage[k] : d), lsSet: (k, v) => { storage[k] = v; }, TF_SEC: { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '6h': 21600, '24h': 86400, '7d': 604800 },
    DBG: Object.fromEntries(['info', 'warn', 'error'].map(k => [k, (...x) => logs.push(x)])),
    XRPL: { shouldDeferBackground: () => true, req: never }, Wallet: { addr: 'wallet-A', walletType: 'local', refresh() {}, signAndSubmit: never }, Xaman: { newCid: () => '' }, LocalAdapter: { signSubmitBatch: never }, LightweightCharts: {}, App: { tab: 'trades' }, Cockpit: { onChartRendered() {} }, Alerts: { check() {} },
  });
  c.token = { issuer: 'issuer-A', currency: 'TOK' };
  c.Data = { _poolFallback: () => null, ohlc: async () => null, spotXRP: never, getPool: never, ammTrades: never, freshenFront: never, accountTrades: never, _ohlcDiag: { tf: '1m', xrplto: 0, otd: 0, gecko: 0 } };
  const pStart = source.indexOf('/* PROOF-PREDICATE:BEGIN');
  const pEnd = source.indexOf('/* PROOF-PREDICATE:END */');
  vm.runInContext(source.slice(pStart, pEnd + '/* PROOF-PREDICATE:END */'.length), c);   // the app's ONE proof standard, verbatim — never a copy
  vm.runInContext(source.slice(source.indexOf('const Chart = {'), source.indexOf('const Adapters = {')) + '\nglobalThis.Chart=Chart;', c);
  vm.runInContext(source.slice(source.indexOf('const Adapters = {'), source.indexOf('const Intel = {')) + '\nglobalThis.Adapters=Adapters;', c);
  const series = { setData: d => { c.drawn = d; }, seriesType: () => 'Candlestick', applyOptions() {}, setMarkers() {}, createPriceLine: () => ({}), removePriceLine() {} };
  const scale = { applyOptions() {}, setVisibleLogicalRange() {}, fitContent() {} };
  c.Chart.ensure = () => { c.Chart.inst = { applyOptions() {}, priceScale: () => scale, timeScale: () => scale, removeSeries() {}, addCandlestickSeries: () => series, addLineSeries: () => series, addHistogramSeries: () => series }; };
  c.Chart._drawOverlays = () => {}; c.Chart._drawFib = () => {}; c.Chart.startLive = () => {};
  c.Chart._preloadTok = 'issuer-A|TOK';
  c.storage = storage; c.logs = logs; c.els = els; c.el = el; c.timers = timers;
  c.fire = ms => { for (const [i, t] of [...timers]) if (t.ms === ms) { timers.delete(i); t.fn(); } };
  return c;
}
const realCandles = (n = 12, sec = 60) => Array.from({ length: n }, (_, i) => ({ time: 1791000000 + i * sec, open: 1 + i * 0.01, high: 1.1 + i * 0.01, low: 0.9 + i * 0.01, close: 1.05 + i * 0.01, volume: 3 }));

test('_cachedCandles: production + pool price + no caches → NO demo fabrication', () => {
  const c = context();
  c.Data._poolFallback = () => ({ price: 1 });
  const out = c.Chart._cachedCandles('1m', c.token);
  assert.equal(out.data, null, 'no synthetic bars in production');
  assert.equal(out.src, null);
});

test('_cachedCandles: persisted real OHLC is served stale-labeled, synthetic rows stripped', () => {
  const c = context();
  const rows = realCandles();
  rows.push({ time: 1791000000 + 12 * 60, open: 1, high: 1, low: 1, close: 1, volume: 0, synthetic: true });
  c.storage['ohlc_1m_issuer-A_TOK'] = { data: rows, ts: 1791133700000 };
  const out = c.Chart._cachedCandles('1m', c.token);
  assert.equal(out.src, 'stale');
  assert.equal(out.data.length, 12, 'only the real rows survive');
  assert.ok(out.data.every(r => !r.synthetic));
  assert.equal(out.ts, 1791133700000, 'persist timestamp carried for the stale label');
});

test('_cachedCandles: demo flag ON → synthetic bars allowed, labeled demo', () => {
  const c = context();
  c.storage['xrpl_demo'] = 1;
  c.Data._poolFallback = () => ({ price: 2 });
  const out = c.Chart._cachedCandles('1m', c.token);
  assert.equal(out.src, 'demo');
  assert.equal(out.data.length, 31);
  assert.ok(out.data.every(r => r.synthetic === true), 'every demo row is marked synthetic');
});

test('all sources down + persisted history → render draws the real candles stale-labeled', async () => {
  const c = context();
  c.storage['ohlc_1m_issuer-A_TOK'] = { data: realCandles(), ts: 1791133700000 };
  c.Chart.tf = '1m';
  await c.Chart.render();
  assert.equal(c.Chart._candleSource, 'stale');
  assert.equal(c.drawn.length, 12, 'real persisted candles drawn, not fabricated bars');
  assert.match(c.el('lowact').innerHTML, /Stale data — last updated/);
  assert.match(c.el('lowact').innerHTML, /Chart\.retry\(\)/, 'stale banner carries a retry');
  assert.equal(c.el('chartNoData').innerHTML, '', 'no-data notice stays empty when data rendered');
});

test('all sources down + nothing cached → render shows the honest no-data state, zero bars', async () => {
  const c = context();
  c.Chart.tf = '1m';
  await c.Chart.render();
  assert.equal(c.Chart._candleSource, null);
  assert.ok(Array.isArray(c.Chart._rows) && c.Chart._rows.length === 0, 'zero bars rendered');
  assert.match(c.el('chartNoData').innerHTML, /No chart data available/);
  assert.match(c.el('chartNoData').innerHTML, /xrpl\.to/, 'failed sources are named');
  assert.match(c.el('chartNoData').innerHTML, /Chart\.retry\(\)/, 'retry button present');
});

test('no-data state self-recovers while the chart is open (round 2)', async () => {
  const c = context();
  let kicks = 0;
  c.Data.ammTrades = () => { kicks++; return Promise.resolve([]); };
  const hasRetryTimer = () => [...c.timers.values()].some(t => t.ms === 15000);
  c.Chart.tf = '6h';
  await c.Chart.render();
  assert.equal(c.Chart._candleSource, null, 'starts in the no-data state');
  assert.ok(hasRetryTimer(), 'self-recovery timer armed');
  const base = kicks;   // the compute itself kicks the scan once; the timer must drive FURTHER attempts on its own
  c.fire(15000); await flush(); await flush();
  assert.ok(kicks > base, 'timer re-kicked the deep scan without any user action');
  assert.ok(hasRetryTimer(), 'still empty → timer re-armed');
  c.Data.ohlc = async () => realCandles(30, 21600);   // sources recover
  await c.Chart.render();
  assert.equal(c.Chart._candleSource, 'live');
  assert.ok(!hasRetryTimer(), 'data on screen → retry timer cleared');
  const atRecovery = kicks;
  c.fire(15000); await flush();
  assert.equal(kicks, atRecovery, 'no further kicks after recovery');
});

test('deep-scan kick is not vetoed by backpressure while the chart is on screen (round 3)', async () => {
  const c = context();   // this harness stubs XRPL.shouldDeferBackground() === true throughout
  let kicks = 0;
  c.Data.ammTrades = () => { kicks++; return Promise.resolve([]); };
  c.Data.pool = { account: 'rPOOLACC', _tkey: 'issuer-A|TOK' };
  c.Data.ohlc = async () => realCandles(1, 604800);   // thin deep series (one 7d-bucket bar), no ledger cache yet
  c.Chart.tf = '7d';
  await c.Chart.render();
  assert.ok(kicks >= 1, 'kick fired on the chart screen despite the backpressure veto');
  const c2 = context();
  let kicks2 = 0;
  c2.Data.ammTrades = () => { kicks2++; return Promise.resolve([]); };
  c2.Data.pool = { account: 'rPOOLACC', _tkey: 'issuer-A|TOK' };
  c2.Data.ohlc = async () => realCandles(1, 604800);
  c2.App.tab = 'wallet';   // user is NOT on the chart → background politeness still applies
  c2.Chart.tf = '7d';
  await c2.Chart.render();
  assert.equal(kicks2, 0, 'off the chart screen, backpressure still gates the kick');
});

test('fragile deep stub joins the self-recovery loop until real depth lands (round 3)', async () => {
  const c = context();
  let kicks = 0;
  c.Data.ammTrades = () => { kicks++; return Promise.resolve([]); };
  c.Data.ohlc = async () => realCandles(1, 604800);
  const hasRetryTimer = () => [...c.timers.values()].some(t => t.ms === 15000);
  c.Chart.tf = '7d';
  await c.Chart.render();
  assert.equal(c.Chart._candleSource, 'live');
  assert.ok(hasRetryTimer(), 'stub commit armed the recovery timer');
  c.fire(15000); await flush(); await flush();
  assert.ok(kicks >= 1, 'timer re-kicked the deep scan');
  assert.equal(c.Chart._nodataTries, 1, 'try budget burns down — stub renders do not refund it');
  assert.ok(hasRetryTimer(), 'still a stub → still armed');
  c.Data.ohlc = async () => realCandles(30, 604800);   // real depth lands
  await c.Chart.render();
  assert.ok(!hasRetryTimer(), 'healthy deep commit clears the loop');
  assert.equal(c.Chart._nodataTries, 0, 'healthy commit resets the budget');
});

test('deep merge: a rich provider series keeps its window, and older ledger bars are prepended — not discarded (round 4)', async () => {
  const c = context();
  const nowSec = 1791133800, DAY = 86400;
  c.Chart.tf = '24h';
  // Provider: 50 consecutive daily bars, now-49d .. now (a rich, non-thin series).
  const provider = Array.from({ length: 50 }, (_, i) => ({ time: nowSec - (49 - i) * DAY, open: 2, high: 2.2, low: 1.8, close: 2 + i * 0.001, volume: 5 }));
  c.Data.ohlc = async () => provider.map(r => ({ ...r }));
  c.Data.pool = { _tkey: 'issuer-A|TOK', account: 'rPOOLACC' };
  c.Data._poolByToken = { 'issuer-A|TOK': { pool: { account: 'rPOOLACC' } } };
  // Ledger bank: 20 consecutive daily trades, now-80d .. now-61d — ALL older than the provider window.
  const trades = Array.from({ length: 20 }, (_, i) => ({ hash: 'L' + i, ts: (nowSec - (80 - i) * DAY) * 1000 + 3600000, priceXRP: 1, amountXRP: 2, amountTok: 3, side: 'buy', maker: 'rPOOLACC' }));
  c.storage['ammhist_rPOOLACC'] = { data: trades, ts: 1791133800000, state: 'complete', marker: null };
  const built = await c.Chart._computeCandles('24h');
  assert.ok(built && built.data && built.data.length, 'a series was built');
  assert.equal(built.src, 'merged', 'the older ledger history merged into the provider series');
  assert.equal(built.coverage.real, 70, 'all 50 provider bars + all 20 older ledger bars are real (pre-fill) rows');
  const oldestLedgerBucket = Math.floor(trades[0].ts / 1000 / DAY) * DAY;
  assert.equal(built.data[0].time, oldestLedgerBucket, 'the chart STARTS at the ledger history — launch-era bars are visible, not dropped');
  const providerFirst = built.data.find(b => b.time === provider[0].time);
  assert.ok(providerFirst && Math.abs(providerFirst.close - provider[0].close) < 1e-9, 'provider values inside their own window are untouched');
});

test('seeded deep history: candles-tier seed bars older than the provider window are prepended even with NO bank (2026-11-27 phone re-test)', async () => {
  const c = context();
  const nowSec = 1791133800, DAY = 86400;
  const base = Math.floor(nowSec / DAY) * DAY;
  c.Chart.tf = '24h';
  // Provider: 50 consecutive daily bars, base-49d .. base (a rich, non-thin series).
  const provider = Array.from({ length: 50 }, (_, i) => ({ time: base - (49 - i) * DAY, open: 2, high: 2.2, low: 1.8, close: 2 + i * 0.001, volume: 5 }));
  c.Data.ohlc = async () => provider.map(r => ({ ...r }));
  c.Data.pool = { _tkey: 'issuer-A|TOK', account: 'rPOOLACC' };
  c.Data._poolByToken = { 'issuer-A|TOK': { pool: { account: 'rPOOLACC' } } };
  c.Data.ammTrades = async () => [];   // the scan kick fires but banks nothing yet — the seed must still surface
  // Seed candles: 30 consecutive daily bars, base-79d .. base-50d — ALL older than the provider window.
  const seedBars = Array.from({ length: 30 }, (_, i) => ({ time: base - (79 - i) * DAY, open: 1, high: 1.1, low: 0.9, close: 1 + i * 0.001, volume: 7 }));
  let seedCalls = 0;
  c.Seed = { candles: async (acct, tf) => { seedCalls++; assert.equal(acct, 'rPOOLACC'); assert.equal(tf, '24h'); return seedBars.map(r => ({ ...r })); } };
  const built = await c.Chart._computeCandles('24h');
  assert.ok(seedCalls >= 1, 'the seed was consulted on a deep tab');
  assert.ok(built && built.data && built.data.length, 'a series was built');
  assert.equal(built.src, 'merged', 'the older seeded history merged into the provider series');
  assert.equal(built.coverage.real, 80, 'all 50 provider bars + all 30 older seed bars are real (pre-fill) rows');
  assert.equal(built.data[0].time, seedBars[0].time, 'the chart STARTS at the seeded history');
  const providerFirst = built.data.find(b => b.time === provider[0].time);
  assert.ok(providerFirst && Math.abs(providerFirst.close - provider[0].close) < 1e-9, 'provider values inside their own window are untouched');
});

test('seeded deep history: with no provider and no bank, the seed stands alone instead of a stub (2026-11-27)', async () => {
  const c = context();
  const nowSec = 1791133800, DAY = 86400;
  const base = Math.floor(nowSec / DAY) * DAY;
  c.Chart.tf = '7d';
  c.Data.ohlc = async () => null;
  c.Data.pool = { _tkey: 'issuer-A|TOK', account: 'rPOOLACC' };
  c.Data._poolByToken = { 'issuer-A|TOK': { pool: { account: 'rPOOLACC' } } };
  c.Data.ammTrades = async () => [];
  const WK = 604800;
  const seedBars = Array.from({ length: 30 }, (_, i) => ({ time: base - (29 - i) * WK, open: 1, high: 1.1, low: 0.9, close: 1, volume: 7 }));
  c.Seed = { candles: async () => seedBars.map(r => ({ ...r })) };
  const built = await c.Chart._computeCandles('7d');
  assert.ok(built && built.data && built.data.length >= 30, 'the seeded series was served');
  assert.equal(built.data[0].time, seedBars[0].time, 'the chart starts at the seeded history');
});

test('history drive: an incomplete bank arms scheduler mode; ticks yield to node deferral, then dispatch (round 4)', async () => {
  const c = context();
  c.Chart.tf = '24h';
  c.Data.ohlc = async () => realCandles(30, 86400);
  c.Data.pool = { _tkey: 'issuer-A|TOK', account: 'rPOOLACC' };
  c.Data.freshenFront = () => Promise.resolve([]);
  let kicks = 0;
  c.Data.ammTrades = () => { kicks++; return Promise.resolve([]); };
  // The pool is known and the bank exists but is INCOMPLETE (interrupted, no marker).
  c.storage['ammhist_rPOOLACC'] = { data: [{ hash: 'x', ts: 1791000000000, priceXRP: 1, amountXRP: 1, amountTok: 1, side: 'buy', maker: 'rPOOLACC' }], ts: 1791133800000, state: 'interrupted', marker: null };
  await c.Chart.render(); await flush(); await flush();
  assert.equal(c.Chart._driveMode, 'complete', 'a healthy-looking deep chart with an unfinished bank arms the drive in scheduler mode');
  assert.ok(c.timers.size && [...c.timers.values()].some(t => t.ms === 15000), 'the drive timer is armed');
  const settled = kicks;
  c.XRPL.shouldDeferBackground = () => true;   // node in a cooldown burst
  c.fire(15000);
  assert.equal(kicks, settled, 'a deferred tick dispatches NOTHING — the scheduler respects the cooldown');
  assert.ok([...c.timers.values()].some(t => t.ms === 15000), '…and re-arms for the next tick instead of dying');
  c.XRPL.shouldDeferBackground = () => false;   // burst over
  c.fire(15000);
  assert.ok(kicks > settled, 'the next tick dispatches the resumable scan');
});

test('_bankIncomplete: only CURRENT proof (verified >= 3, round 7) counts as proven', () => {
  const c = context();
  c.Data.pool = { _tkey: 'issuer-A|TOK', account: 'rPOOLACC' };
  c.storage['ammhist_rPOOLACC'] = { data: [], ts: 1791133800000, state: 'complete', marker: null };
  assert.equal(c.Chart._bankIncomplete(), true, 'legacy complete (no proof) → the drive keeps working');
  c.storage['ammhist_rPOOLACC'] = { data: [], ts: 1791133800000, state: 'complete', marker: null, verified: 2 };
  assert.equal(c.Chart._bankIncomplete(), true, 'an OLD-standard stamp (verified:2) no longer bypasses re-proof');
  c.storage['ammhist_rPOOLACC'] = { data: [], ts: 1791133800000, state: 'complete', marker: null, verified: 3 };
  assert.equal(c.Chart._bankIncomplete(), true, 'a BARE verified:3 stamp without its creation evidence does not count (round 8)');
  c.storage['ammhist_rPOOLACC'] = { data: [], ts: 1791133800000, state: 'complete', marker: null, verified: 3, covCreate: true, covCreateHash: 'birthhash', covCreateLedger: 93617825, covOldestTx: 500, covCreateValidated: true };
  assert.equal(c.Chart._bankIncomplete(), false, 'current proof WITH the full evidence set → proven, the drive stands down');
  c.storage['ammhist_rPOOLACC'] = { data: [], ts: 1791133800000, state: 'interrupted', marker: null, verified: 2 };
  assert.equal(c.Chart._bankIncomplete(), true, 'interrupted is incomplete regardless of proof fields');
});

test('bank identity at the chart layer: _bankIncomplete convicts missing/wrong bankCur when the resolved pool is in view (round 11)', () => {
  const c = context();
  const full = { data: [], ts: 1791133800000, state: 'complete', marker: null, verified: 3, covCreate: true, covCreateHash: 'birthhash', covCreateLedger: 93617825, covOldestTx: 500, covCreateValidated: true };
  c.Data.pool = { account: 'rPOOLACC', _tkey: 'issuer-A|TOK', raw: { amount: '500000000', amount2: { currency: 'XMEME', issuer: 'issuer-A', value: '9' } } };   // the resolved pool, asset 'XMEME'
  c.storage['ammhist_rPOOLACC'] = { ...full, bankCur: 'XMEME' };
  assert.equal(c.Chart._bankIncomplete(), false, 'matching identity + full proof → complete, the drive stands down');
  c.storage['ammhist_rPOOLACC'] = { ...full, bankCur: 'OTHER' };
  assert.equal(c.Chart._bankIncomplete(), true, 'wrong bankCur → incomplete: the scheduler will invoke the scan repair');
  c.storage['ammhist_rPOOLACC'] = { ...full };
  assert.equal(c.Chart._bankIncomplete(), true, 'missing bankCur → incomplete when the resolved asset is in view');
  c.Data.pool = null;
  c.storage['ammhist_rPOOLACC'] = { ...full, bankCur: 'OTHER' };
  assert.equal(c.Chart._bankIncomplete(), false, 'no resolved pool in view → the chart cannot convict; the scan stays the authority');
});
