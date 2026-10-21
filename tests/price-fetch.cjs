// PR #55 Ticket 2 — price fetch: priority-preserving early return in App.refreshXrpUsd().
// Sources start together; a valid primary returns immediately without waiting for hung
// backups; a valid fallback is taken the moment every higher-priority source has failed.
// Read-only VM-slice tests — never signs or submits.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const assert = require('node:assert/strict'), { test } = require('node:test');
const source = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'index.html'), 'utf8');

function priceCtx(fetchImpl) {
  const store = {};
  const els = {};
  const el = id => els[id] || (els[id] = { innerHTML: '', textContent: '', style: {}, classList: { toggle() {}, remove() {}, add() {} }, disabled: false });
  const c = vm.createContext({
    Map, Set, Promise, Date, Math, Number, JSON, Error,
    $: el,
    lsGet: (k, d) => (k in store ? store[k] : d),
    lsSet: (k, v) => { store[k] = v; },
    DBG: { info() {}, warn() {}, error() {} },
    fetch: fetchImpl,
  });
  c.store = store; c.el = el;
  c.Chart = { _xrpUsd: 0, _xrpUsdTs: 0, _xrpUsdSource: '' };
  const mStart = source.indexOf('async refreshXrpUsd() {');
  const mEnd = source.indexOf('async refreshHeaderPrice()', mStart);
  assert.ok(mStart > 0 && mEnd > mStart, 'refreshXrpUsd slice found');
  const body = source.slice(mStart, mEnd).replace('async refreshXrpUsd() {', 'async function() {').replace(/},\s*$/, '}');
  c.run = async () => {
    const f = vm.runInContext('(' + body + ')', c);
    return f.call({});
  };
  return c;
}

const ok = (ms, body) => new Promise(r => setTimeout(() => r({ ok: true, json: async () => body }), ms));
const fail = (ms) => new Promise((_, rej) => setTimeout(() => rej(new Error('aborted')), ms));   // hung source hitting its abort deadline

function fetchBy(map) {
  const starts = [];
  const f = (url) => {
    starts.push(url);
    if (url.includes('binance')) return map.binance;
    if (url.includes('xrpl.to')) return map.xrplto;
    return map.gecko;
  };
  f.starts = starts;
  return f;
}

test('fast primary returns immediately — hung backups never delay the paint', async () => {
  const fetchImpl = fetchBy({
    binance: ok(20, { price: '2.1' }),
    xrplto: fail(7000),                       // hung until its 7s abort
    gecko: ok(5000, { ripple: { usd: 9.9 } }), // slow backup
  });
  const c = priceCtx(fetchImpl);
  const t0 = Date.now();
  const price = await c.run();
  const dt = Date.now() - t0;
  assert.equal(price, 2.1, 'primary price won');
  assert.ok(dt < 1000, 'returned in ' + dt + 'ms — did not wait for hung/slow backups');
  assert.equal(fetchImpl.starts.length, 3, 'all three sources still started in parallel');
  assert.equal(c.store['xrpUsdLastGood'].price, 2.1, 'winner persisted as last-good');
  assert.equal(c.Chart._xrpUsdSource, 'Binance.US');
});

test('failed primary + ready secondary + hung tertiary → secondary without waiting on tertiary', async () => {
  const fetchImpl = fetchBy({
    binance: fail(30),                                     // primary fails fast
    xrplto: ok(60, { exch: { USD: '2.5' } }),              // secondary ready
    gecko: fail(7000),                                     // tertiary hung
  });
  const c = priceCtx(fetchImpl);
  const t0 = Date.now();
  const price = await c.run();
  const dt = Date.now() - t0;
  assert.equal(price, 2.5, 'secondary price taken once primary failed');
  assert.ok(dt < 1000, 'returned in ' + dt + 'ms — tertiary never waited on');
  assert.equal(c.Chart._xrpUsdSource, 'xrpl.to');
});

test('valid secondary still waits while the primary is merely slow', async () => {
  const fetchImpl = fetchBy({
    binance: ok(200, { price: '2.1' }),        // slow but valid primary
    xrplto: ok(30, { exch: { USD: '2.5' } }),  // fast secondary — must NOT pre-empt the primary
    gecko: fail(7000),
  });
  const c = priceCtx(fetchImpl);
  const price = await c.run();
  assert.equal(price, 2.1, 'priority preserved: primary wins over a faster fallback');
});

test('all sources fail → recent last-good is kept', async () => {
  const fetchImpl = fetchBy({ binance: fail(20), xrplto: fail(30), gecko: fail(40) });
  const c = priceCtx(fetchImpl);
  c.store['xrpUsdLastGood'] = { price: 1.9, ts: Date.now() - 60 * 1000, source: 'test' };
  const price = await c.run();
  assert.equal(price, 1.9, 'last-good returned when every live source fails');
  assert.equal(c.Chart._xrpUsd, 1.9, 'last-good painted at cold start');
});
