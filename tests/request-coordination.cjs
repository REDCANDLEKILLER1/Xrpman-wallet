// PR #55 Ticket 5 — provider request coordination.
// Concurrent identical requests share one flight; a 429 raises ONE shared cooldown with
// exponential backoff + jitter that honors Retry-After; telemetry counts outcomes per
// provider; the GeckoTerminal pool id uses the verified token-address form.
// Read-only VM-slice tests — never signs or submits.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const assert = require('node:assert/strict'), { test } = require('node:test');
const source = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'index.html'), 'utf8');
const flush = () => new Promise(setImmediate);

function dataCtx(fetchImpl) {
  let time = 1791239000000;
  const store = {};
  const c = vm.createContext({
    Map, Set, Promise, Date, Math, Number, JSON, Error,
    now: () => time,
    TK: () => c.token,
    curCode: x => x, curCanon: x => String(x).replace(/^\$+/, ''), curDisplay: x => '$' + x,
    lsGet: (k, d) => (k in store ? store[k] : d),
    lsSet: (k, v) => { store[k] = v; },
    DBG: { info() {}, warn() {}, error() {} },
    CONFIG: { ohlcBase: 'https://api.xrpl.to/v1' },
    xrpltoKey: () => 'test-key',
    xrpltoAuth: (url) => ({ url, headers: {} }),
    fetch: fetchImpl,
  });
  c.token = { issuer: 'rISSUER', currency: 'TOK' };
  c.store = store;
  c.advance = ms => { time += ms; };
  const start = source.indexOf('const Data = {');
  const end = source.indexOf('const App = {');
  assert.ok(start > 0 && end > start, 'Data slice found (coord layer lives at the head of Data)');
  vm.runInContext(source.slice(start, end) + '\nglobalThis.Data = Data;', c);
  const mStart = source.indexOf('const MarketData = {');
  const mEnd = source.indexOf('const Data = {');
  vm.runInContext(source.slice(mStart, mEnd) + '\nglobalThis.MarketData = MarketData;', c);
  return c;
}

// A REAL fetch Response: its body is SINGLE-USE — any second read (json or text, in any
// combination) rejects. The stub enforces this because the coordination layer shares one
// response among deduped callers; a stub that allowed unlimited reads hid exactly that bug.
const resp = (status, body, headers) => {
  let used = false;
  const take = () => { if (used) throw new TypeError('Body has already been read'); used = true; };
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h) => (headers && headers[h]) || null },
    json: async () => { take(); return typeof body === 'string' ? JSON.parse(body) : body; },
    text: async () => { take(); return typeof body === 'string' ? body : JSON.stringify(body || {}); },
  };
};

test('in-flight dedupe: concurrent identical GETs share ONE network request', async () => {
  let fetches = 0, release;
  const gate = new Promise(r => { release = r; });
  const c = dataCtx(async () => { fetches++; await gate; return resp(200, { token: { exch: 1 } }); });
  const p1 = c.Data._httpGet('u1', 'https://api.xrpl.to/v1/token/x', { provider: 'xrplto' });
  const p2 = c.Data._httpGet('u1', 'https://api.xrpl.to/v1/token/x', { provider: 'xrplto' });
  const p3 = c.Data._httpGet('u2', 'https://api.xrpl.to/v1/token/y', { provider: 'xrplto' });
  release();
  const [r1, r2] = await Promise.all([p1, p2, p3]);
  assert.equal(fetches, 2, 'two distinct URLs → two fetches; the duplicate shared a flight');
  assert.equal(r1, r2, 'deduped callers receive the same flight result');
  const t = c.Data.telemetry();
  assert.equal(t.xrplto.ok, 2, 'telemetry counted both real fetches');
});

test('shared cooldown: exponential backoff + jitter, Retry-After is a floor', () => {
  const c = dataCtx(async () => resp(200, {}));
  const D = c.Data;
  const m1 = D._note429('xrplto', 0);
  assert.ok(m1 >= 2000 && m1 <= 2500, 'first strike ~2s + jitter, got ' + m1);
  const m2 = D._note429('xrplto', 0);
  assert.ok(m2 >= 4000 && m2 <= 5000, 'second strike ~4s + jitter (exponential), got ' + m2);
  const m3 = D._note429('xrplto', 30000);
  assert.equal(m3, 30000, 'Retry-After 30s wins over computed backoff');
  assert.ok(D._cooling('xrplto') >= 29000, 'cooldown is live and shared');
  assert.equal(D.telemetry().xrplto.r429, 3, '429s counted in telemetry');
});

test('a 429 on the metadata path raises the cooldown the OHLC path honors — no 700ms retry', async () => {
  let fetches = 0;
  const c = dataCtx(async () => { fetches++; return resp(429, 'rate limited', { 'Retry-After': '5' }); });
  c.Data._xrpltoSlot = async () => {};
  c.Data._ohlcRaw = {};
  const out = await c.MarketData._get('https://api.xrpl.to/v1/token/rISSUER_TOK', 2);
  assert.equal(out, null, 'gives up cleanly instead of hammering');
  assert.equal(fetches, 1, 'ONE request — the retry saw the shared cooldown and stopped (old code: 3 requests 700ms apart)');
  const blocked = await c.Data._fetchOHLC('1h', 100);
  assert.equal(blocked, null);
  assert.equal(fetches, 1, 'OHLC fetch honored the same cooldown — zero extra requests');
});

test('tokenDetail: two concurrent consumers share one fetch', async () => {
  let fetches = 0, release;
  const gate = new Promise(r => { release = r; });
  const c = dataCtx(async () => { fetches++; await gate; return resp(200, { token: { exch: 0.5 } }); });
  const a = c.MarketData.tokenDetail();
  const b = c.MarketData.tokenDetail();
  release();
  const [ra, rb] = await Promise.all([a, b]);
  assert.equal(fetches, 1, 'concurrent tokenDetail calls deduped to one request');
  assert.equal(ra.exch, 0.5);
  assert.equal(rb.exch, 0.5);
});

test('Gecko pool id uses the verified token-address form and USD-denominated candles', async () => {
  const urls = [];
  const row = [1791000000, 1, 1.2, 0.9, 1.1, 5];
  const c = dataCtx(async (url) => { urls.push(url); return resp(200, { data: { attributes: { ohlcv_list: [row] } } }); });
  const rows = await c.Data._fetchGecko('1h');
  assert.ok(rows && rows.length === 1, 'candles returned');
  assert.ok(urls[0].includes('/pools/rISSUER.TOK_XRP/'), 'pool id is issuer.currency (token address), got: ' + urls[0]);
  assert.ok(urls[0].includes('currency=usd'), 'candles requested in USD — the documented denomination for pair prices');
});

test('AMM deep scan: foreground lane on the chart screen + partial history banked at checkpoints (round 2)', async () => {
  const c = dataCtx(async () => resp(200, {}));
  const D = c.Data;
  c.App = { tab: 'trades' };
  c.Chart = { _cc: {}, render() {} };
  c.TKSYM = () => 'TOK';
  c.short = x => String(x).slice(0, 8);
  c.setTimeout = (fn, ms) => setTimeout(fn, Math.min(ms || 0, 1));
  c.clearTimeout = clearTimeout;
  D.getPool = async () => ({ account: 'rPOOLACC' });
  D.parseTxList = (txs) => txs.map(tx => ({ hash: tx.hash, ts: tx.ts, priceXRP: 1, amountXRP: 2, amountTok: 3, side: 'buy', maker: 'rPOOLACC' }));
  const calls = [];
  let releaseLast;
  const pages = [];
  for (let i = 0; i < 7; i++) pages.push({ txs: [{ hash: 'h' + (i * 2), ts: 1000 + i * 2 }, { hash: 'h' + (i * 2 + 1), ts: 1001 + i * 2 }], marker: i < 6 ? 'm' + (i + 1) : null });
  c.XRPL = { req: (r, o) => {
    calls.push({ marker: r.marker, foreground: o && o.foreground });
    const pg = pages[calls.length - 1];
    if (calls.length === 7) return new Promise(res => { releaseLast = () => res({ result: { transactions: pg.txs, marker: pg.marker } }); });
    return Promise.resolve({ result: { transactions: pg.txs, marker: pg.marker } });
  } };
  const run = D.ammTrades();
  for (let i = 0; i < 60 && !c.store['ammhist_rPOOLACC']; i++) await new Promise(r => setTimeout(r, 5));
  const mid = c.store['ammhist_rPOOLACC'];
  assert.ok(mid, 'partial history persisted BEFORE the scan finished');
  assert.equal(mid.state, 'interrupted');
  assert.equal(mid.marker, 'm6');
  assert.equal(mid.data.length, 12, 'six pages × two trades banked at the checkpoint');
  assert.ok(calls.length >= 6 && calls.every(x => x.foreground === true), 'every page took the foreground lane while the chart is on screen');
  releaseLast();
  const out = await run;
  assert.equal(out.length, 14);
  assert.equal(c.store['ammhist_rPOOLACC'].state, 'complete');
});

test('deduped callers can ALL read the shared body (single-use Response, round 4)', async () => {
  let fetches = 0;
  const c = dataCtx(async () => { fetches++; return resp(200, { a: 1 }); });
  const p1 = c.Data._httpGet('shared', 'https://example.test/x', { provider: 'xrplto' });
  const p2 = c.Data._httpGet('shared', 'https://example.test/x', { provider: 'xrplto' });
  const s1 = await p1, s2 = await p2;
  assert.equal(fetches, 1, 'still one network request for both callers');
  assert.deepEqual(await s1.json(), { a: 1 }, 'first reader parses the body');
  assert.deepEqual(await s2.json(), { a: 1 }, 'second reader parses it too — no "Body has already been read"');
  assert.equal(await s2.text(), '{"a":1}', 'text() still available after json()');
  assert.deepEqual(await s1.json(), { a: 1 }, 'repeat reads keep working');
});
