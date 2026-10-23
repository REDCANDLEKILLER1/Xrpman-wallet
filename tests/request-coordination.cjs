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
  // The checkpoint-durability hotfix routes bank writes through the REAL lsSetVerified,
  // which speaks localStorage directly — so this harness now provides a localStorage
  // adapter over the same store (values stay parsed objects in `store`, exactly as the
  // old lsGet/lsSet stubs behaved) and slices the app's real storage helpers below.
  const localStorage = {
    getItem: (k) => { const key = k.replace(/^test_/, ''); return key in store ? JSON.stringify(store[key]) : null; },
    setItem: (k, v) => { store[k.replace(/^test_/, '')] = JSON.parse(v); },
    removeItem: (k) => { delete store[k.replace(/^test_/, '')]; },
  };
  const c = vm.createContext({
    Map, Set, Promise, Date, Math, Number, JSON, Error,
    now: () => time,
    TK: () => c.token,
    curCode: x => x, curCanon: x => String(x).replace(/^\$+/, ''), curDisplay: x => '$' + x,
    localStorage, VKEY: 'test',
    DBG: { info() {}, warn() {}, error() {} },
    CONFIG: { ohlcBase: 'https://api.xrpl.to/v1' },
    xrpltoKey: () => 'test-key',
    xrpltoAuth: (url) => ({ url, headers: {} }),
    fetch: fetchImpl,
  });
  const gStart = source.indexOf('function lsGet');
  const gEnd = source.indexOf('\n}', source.indexOf('function lsSetVerified')) + 2;
  vm.runInContext(source.slice(gStart, gEnd), c);   // the app's REAL storage helpers (lsGet/lsSet/lsSetVerified), verbatim
  c.token = { issuer: 'rISSUER', currency: 'TOK' };
  c.store = store;
  c.advance = ms => { time += ms; };
  const pStart = source.indexOf('/* PROOF-PREDICATE:BEGIN');
  const pEnd = source.indexOf('/* PROOF-PREDICATE:END */');
  assert.ok(pStart > 0 && pEnd > pStart, 'shared proof predicate block found');
  vm.runInContext(source.slice(pStart, pEnd + '/* PROOF-PREDICATE:END */'.length), c);   // the app's ONE proof standard, verbatim — never a copy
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

test('Gecko pool id uses the verified currency-first form and USD-denominated candles', async () => {
  const urls = [];
  const row = [1791000000, 1, 1.2, 0.9, 1.1, 5];
  const c = dataCtx(async (url) => { urls.push(url); return resp(200, { data: { attributes: { ohlcv_list: [row] } } }); });
  const rows = await c.Data._fetchGecko('1h');
  assert.ok(rows && rows.length === 1, 'candles returned');
  // Round 4 correction (DOT, verified live against $XRPMAN's real pool): the id is
  // CURRENCY.ISSUER_XRP with the currency in its true ledger form. The ticket-5 version of
  // this test asserted issuer-first — that was the testing error that hid a working source.
  assert.ok(urls[0].includes('/pools/TOK.rISSUER_XRP/'), 'pool id is currency.issuer (true currency first), got: ' + urls[0]);
  assert.ok(urls[0].includes('currency=usd'), 'candles requested in USD — the documented denomination for pair prices');
});

test('AMM deep scan: foreground lane on the chart screen + partial history banked at checkpoints (rounds 2+4)', async () => {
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
  // Round 4: checkpoints now bank every 2 pages (was 6) — poll until the frontier reaches m6.
  for (let i = 0; i < 80 && !(c.store['ammhist_rPOOLACC'] && c.store['ammhist_rPOOLACC'].marker === 'm6'); i++) await new Promise(r => setTimeout(r, 5));
  const mid = c.store['ammhist_rPOOLACC'];
  assert.ok(mid, 'partial history persisted BEFORE the scan finished');
  assert.equal(mid.state, 'interrupted');
  assert.equal(mid.marker, 'm6');
  assert.equal(mid.data.length, 12, 'six pages × two trades banked at the checkpoint');
  assert.ok(calls.length >= 6 && calls.every(x => x.foreground === true), 'every page took the foreground lane while the chart is on screen');
  for (let i = 0; i < 80 && !releaseLast; i++) await new Promise(r => setTimeout(r, 5));   // …and for the held last page to be requested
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

test('first-page failure banks a marker-less INCOMPLETE state, and the next call RESTARTS instead of serving it as fresh (round 4)', async () => {
  const c = dataCtx(async () => resp(200, {}));
  const D = c.Data;
  c.App = { tab: 'trades' };
  c.Chart = { _cc: {}, render() {} };
  c.TKSYM = () => 'TOK';
  c.short = x => String(x).slice(0, 8);
  c.setTimeout = (fn, ms) => setTimeout(fn, Math.min(ms || 0, 1));
  c.clearTimeout = clearTimeout;
  // The trap, set up exactly as it occurs in the wild: a COMPLETE bank whose timestamp has gone
  // STALE (>6h), so the next call really scans; the fresh scan's first page then fails, and the
  // end-of-run persist banks { fresh ts, existing data, state 'interrupted', NO marker }. The old
  // state machine read that as "fresh cache, nothing to resume" and served it forever.
  const seedTrade = { hash: 'seed0', ts: 500, priceXRP: 1, amountXRP: 2, amountTok: 3, side: 'buy', maker: 'rPOOLACC' };
  c.store['ammhist_rPOOLACC'] = { data: [seedTrade], ts: c.now() - 7 * 3600000, state: 'complete', marker: null, pages: 9 };
  D.getPool = async () => ({ account: 'rPOOLACC' });
  D.freshenFront = async (acct, have) => have;   // front-refresh has its own coverage; keep page counts scan-only here
  D.parseTxList = (txs) => txs.map(tx => ({ hash: tx.hash, ts: tx.ts, priceXRP: 1, amountXRP: 2, amountTok: 3, side: 'buy', maker: 'rPOOLACC' }));
  let mode = 'fail';
  const calls = [];
  c.XRPL = { req: (r) => {
    calls.push(r.marker);
    if (mode === 'fail') return Promise.reject(new Error('socket closed'));
    if (!r.marker) return Promise.resolve({ result: { transactions: [{ hash: 'n1', ts: 2000 }], marker: 'mA' } });
    return Promise.resolve({ result: { transactions: [{ hash: 'n2', ts: 1000 }], marker: null } });
  } };
  const r1 = await D.ammTrades();
  assert.equal(calls.length, 13, 'first-page failure: the page is retried inside its 45s wall-clock budget up to the hard ceiling (12 retries under a frozen test clock), then the run ends interrupted');
  assert.equal(r1.length, 1, 'the failure must not shrink the known history');
  const banked = c.store['ammhist_rPOOLACC'];
  assert.equal(banked.state, 'interrupted', 'interruption is banked as INCOMPLETE…');
  assert.ok(!banked.marker, '…with NO marker (the first page never landed) — the old trap state');
  assert.equal(banked.data.length, 1, 'known history preserved');
  mode = 'ok';
  c.advance(21000);   // past the 20s resume cooldown
  const before = calls.length;
  const r2 = await D.ammTrades();
  assert.ok(calls.length > before, 'the marker-less incomplete bank RESTARTED the scan (no fresh-cache trap)');
  assert.equal(calls[before], undefined, 'restart begins from the newest page (no marker)');
  assert.equal(r2.length, 3, 'seed + two restarted pages, deduped');
  assert.equal(c.store['ammhist_rPOOLACC'].state, 'complete', 'the restarted scan reached the terminal page');
});

test('a parser exception releases the scan locks — the pool is not wedged (round 4)', async () => {
  const c = dataCtx(async () => resp(200, {}));
  const D = c.Data;
  c.App = { tab: 'trades' };
  c.Chart = { _cc: {}, render() {} };
  c.TKSYM = () => 'TOK';
  c.short = x => String(x).slice(0, 8);
  c.setTimeout = (fn, ms) => setTimeout(fn, Math.min(ms || 0, 1));
  c.clearTimeout = clearTimeout;
  D.getPool = async () => ({ account: 'rPOOLACC' });
  let explode = true;
  D.parseTxList = (txs) => { if (explode) throw new Error('parser boom'); return txs.map(tx => ({ hash: tx.hash, ts: tx.ts, priceXRP: 1, amountXRP: 2, amountTok: 3, side: 'buy', maker: 'rPOOLACC' })); };
  c.XRPL = { req: () => Promise.resolve({ result: { transactions: [{ hash: 'x1', ts: 1000 }], marker: null } }) };
  await assert.rejects(D.ammTrades(), /parser boom/, 'the parser failure surfaces to the caller');
  assert.equal(D._scan_rPOOLACC, false, 'the pool claim was released by the finally');
  assert.equal(D['_scanP_rISSUER|TOK'], undefined, 'the token promise lock was released by the finally');
  explode = false;
  const out = await D.ammTrades();
  assert.equal(out.length, 1, 'a later call scans normally — the exception did not wedge the pool');
  assert.equal(c.store['ammhist_rPOOLACC'].state, 'complete');
});

test('a zero-swap page still advances the cursor, and the scan can terminate complete right after one (round 4)', async () => {
  const c = dataCtx(async () => resp(200, {}));
  const D = c.Data;
  c.App = { tab: 'trades' };
  c.Chart = { _cc: {}, render() {} };
  c.TKSYM = () => 'TOK';
  c.short = x => String(x).slice(0, 8);
  c.setTimeout = (fn, ms) => setTimeout(fn, Math.min(ms || 0, 1));
  c.clearTimeout = clearTimeout;
  D.getPool = async () => ({ account: 'rPOOLACC' });
  D.parseTxList = (txs) => txs.filter(tx => tx.priced).map(tx => ({ hash: tx.hash, ts: tx.ts, priceXRP: 1, amountXRP: 2, amountTok: 3, side: 'buy', maker: 'rPOOLACC' }));
  const seen = [];
  c.XRPL = { req: (r) => {
    seen.push(r.marker);
    if (!r.marker) return Promise.resolve({ result: { transactions: [{ hash: 's1', ts: 3000, priced: true }], marker: 'm1' } });
    if (r.marker === 'm1') return Promise.resolve({ result: { transactions: [{ hash: 'z1', ts: 2000 }], marker: 'm2' } });   // page 2: transactions, ZERO priceable swaps
    return Promise.resolve({ result: { transactions: [{ hash: 'z2', ts: 1000 }], marker: null } });                        // page 3: zero swaps again, terminal
  } };
  const out = await D.ammTrades();
  assert.deepEqual(seen, [undefined, 'm1', 'm2'], 'the cursor advanced THROUGH the zero-swap page (m1 → m2)');
  assert.equal(out.length, 1, 'only the one priceable trade was banked');
  assert.equal(c.store['ammhist_rPOOLACC'].state, 'complete', 'terminal completion after zero-swap pages is a proven completion');
});

// CONTRACT CHANGE (stale-continuation ticket, DOT, post-PR #57 — flagged for DOT's
// ratification): round 4 pinned this scenario the other way — a scan that lost the screen
// mid-flight still banked its completion ("a valid creation proof authorizes the commit").
// DOT's ticket revoked that: a superseded run commits NOTHING, however valid the page.
// The scenario below is byte-identical to round 4's; only the banking expectation changed.
// What round 4 still owns here: completion/pausing invalidation is scoped to the PINNED
// token's caches and never touches the new token's.
test('token switch mid-scan: the superseded scan drops its in-flight page and banks nothing, but invalidates only its own caches (round 4 cache scope; banking per the stale-continuation ticket)', async () => {
  const c = dataCtx(async () => resp(200, {}));
  const D = c.Data;
  c.App = { tab: 'trades' };
  c.Chart = { _cc: { '7d|rISSUER|TOK': { data: [{}], ts: 111 }, '7d|rOTHER|OTOK': { data: [{}], ts: 222 } }, render() {} };
  c.TKSYM = () => 'TOK';
  c.short = x => String(x).slice(0, 8);
  c.setTimeout = (fn, ms) => setTimeout(fn, Math.min(ms || 0, 1));
  c.clearTimeout = clearTimeout;
  D.getPool = async () => ({ account: 'rPOOLACC' });
  D.parseTxList = (txs) => txs.map(tx => ({ hash: tx.hash, ts: tx.ts, priceXRP: 1, amountXRP: 2, amountTok: 3, side: 'buy', maker: 'rPOOLACC' }));
  let releasePage2;
  let n = 0;
  c.XRPL = { req: () => {
    n++;
    if (n === 1) return Promise.resolve({ result: { transactions: [{ hash: 'a1', ts: 2000 }], marker: 'm1' } });
    return new Promise(res => { releasePage2 = () => res({ result: { transactions: [{ hash: 'a2', ts: 1000 }], marker: null } }); });
  } };
  const run = D.ammTrades();
  for (let i = 0; i < 40 && n < 2; i++) await new Promise(r => setTimeout(r, 5));
  c.token = { issuer: 'rOTHER', currency: 'OTOK' };   // the user switches tokens mid-scan
  releasePage2();
  const out = await run;
  assert.equal(out.length, 1, 'the run returns only the page it processed WHILE it owned the scan — the in-flight page was dropped whole');
  assert.equal(c.store['ammhist_rPOOLACC'], undefined, 'NO completion banked: a valid terminal page does not authorize a superseded run to commit (stale-continuation ticket)');
  assert.equal(c.Chart._cc['7d|rISSUER|TOK'].ts, 0, 'the PINNED token\'s chart caches were invalidated');
  assert.equal(c.Chart._cc['7d|rOTHER|OTOK'].ts, 222, 'the NEW token\'s caches were NOT touched by the old scan');
});

test('concurrent ammTrades calls share ONE scan operation (round 4 single-flight)', async () => {
  const c = dataCtx(async () => resp(200, {}));
  const D = c.Data;
  c.App = { tab: 'trades' };
  c.Chart = { _cc: {}, render() {} };
  c.TKSYM = () => 'TOK';
  c.short = x => String(x).slice(0, 8);
  c.setTimeout = (fn, ms) => setTimeout(fn, Math.min(ms || 0, 1));
  c.clearTimeout = clearTimeout;
  let poolCalls = 0;
  D.getPool = async () => { poolCalls++; await new Promise(r => setTimeout(r, 5)); return { account: 'rPOOLACC' }; };
  D.parseTxList = (txs) => txs.map(tx => ({ hash: tx.hash, ts: tx.ts, priceXRP: 1, amountXRP: 2, amountTok: 3, side: 'buy', maker: 'rPOOLACC' }));
  let pages = 0;
  c.XRPL = { req: () => { pages++; return Promise.resolve({ result: { transactions: [{ hash: 'p' + pages, ts: pages * 1000 }], marker: pages < 3 ? 'm' + pages : null } }); } };
  const [a, b] = await Promise.all([D.ammTrades(), D.ammTrades()]);
  assert.equal(poolCalls, 1, 'one pool resolution for both callers');
  assert.equal(pages, 3, 'one scan paged — not two overlapping scans');
  assert.deepEqual(a, b, 'both callers received the same history');
});

test('legacy shallow "complete" bank without proof is re-proven by a real scan, trades preserved (round 5)', async () => {
  const c = dataCtx(async () => resp(200, {}));
  const D = c.Data;
  c.App = { tab: 'trades' };
  c.Chart = { _cc: {}, render() {} };
  c.TKSYM = () => 'TOK';
  c.short = x => String(x).slice(0, 8);
  c.setTimeout = (fn, ms) => setTimeout(fn, Math.min(ms || 0, 1));
  c.clearTimeout = clearTimeout;
  // Michael's phone, exactly: a FRESH bank labeled 'complete' by an older build, no proof
  // fields. Round 4 trusted the label and never scanned again.
  const seedTrade = { hash: 'seed0', ts: 500, priceXRP: 1, amountXRP: 2, amountTok: 3, side: 'buy', maker: 'rPOOLACC' };
  c.store['ammhist_rPOOLACC'] = { data: [seedTrade], ts: c.now(), state: 'complete', marker: null, pages: 9 };
  D.getPool = async () => ({ account: 'rPOOLACC' });
  D.freshenFront = async (acct, have) => have;
  D.parseTxList = (txs) => txs.map(tx => ({ hash: tx.hash, ts: tx.ts, priceXRP: 1, amountXRP: 2, amountTok: 3, side: 'buy', maker: 'rPOOLACC' }));
  const calls = [];
  c.XRPL = { req: (r) => {
    calls.push(r.marker);
    if (!r.marker) return Promise.resolve({ result: { transactions: [{ hash: 'n1', ts: 2000 }], marker: 'mA' } });
    return Promise.resolve({ result: { transactions: [{ hash: 'seed0', ts: 500, TransactionType: 'AMMCreate', validated: true, ledger_index: 93617825, meta: { TransactionResult: 'tesSUCCESS', AffectedNodes: [{ CreatedNode: { LedgerEntryType: 'AccountRoot', NewFields: { Account: 'rPOOLACC' } } }] } }, { hash: 'n2', ts: 1000 }], marker: null } });   // the full walk re-covers the old trade, as the real ledger does — and reaches the pool's creation
  } };
  const out = await D.ammTrades();
  assert.deepEqual(calls, [undefined, 'mA'], 'the legacy label did NOT short-circuit — a real scan walked from the newest page');
  assert.equal(out.length, 3, 'the re-proven history keeps the legacy trade');
  const banked = c.store['ammhist_rPOOLACC'];
  assert.equal(banked.state, 'complete');
  assert.equal(banked.verified, 3, 'the completion carries CURRENT proof (round 7: creation boundary reached)');
  assert.equal(banked.covOldestTrade, 500, 'coverage evidence records how far back the bank reaches');
});

test('malformed account_tx responses can never certify completion (round 5)', async () => {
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
  let mode = 'malformed';
  let calls = 0;
  c.XRPL = { req: (r) => {
    calls++;
    if (mode === 'malformed') return Promise.resolve({ result: {} });   // no transactions array, no marker — DOT's reproduction
    if (!r.marker) return Promise.resolve({ result: { transactions: [{ hash: 'g1', ts: 2000 }], marker: 'mA' } });
    return Promise.resolve({ result: { transactions: [{ hash: 'g2', ts: 1000, TransactionType: 'AMMCreate', validated: true, ledger_index: 93617825, meta: { TransactionResult: 'tesSUCCESS', AffectedNodes: [{ CreatedNode: { LedgerEntryType: 'AccountRoot', NewFields: { Account: 'rPOOLACC' } } }] } }], marker: null } });
  } };
  const r1 = await D.ammTrades();
  assert.equal(calls, 13, 'the malformed page is retried inside the budget (1 + 12 under a frozen clock), then the run ends');
  assert.equal(r1.length, 0);
  assert.equal(c.store['ammhist_rPOOLACC'].state, 'interrupted', 'malformed responses end interrupted — never complete');
  assert.equal(c.store['ammhist_rPOOLACC'].verified, undefined, 'no proof was written');
  mode = 'good';
  c.advance(21000);
  const r2 = await D.ammTrades();
  assert.equal(r2.length, 2);
  assert.equal(c.store['ammhist_rPOOLACC'].state, 'complete');
  assert.equal(c.store['ammhist_rPOOLACC'].verified, 3, 'a healthy terminal page at the creation boundary earns the proof');
  assert.equal(c.store['ammhist_rPOOLACC'].covOldestTx, 1000, 'coverage tracks the oldest transaction actually seen');
});

test('zero-swap checkpoints persist the cursor even when the bank is empty (round 5)', async () => {
  const c = dataCtx(async () => resp(200, {}));
  const D = c.Data;
  c.App = { tab: 'trades' };
  c.Chart = { _cc: {}, render() {} };
  c.TKSYM = () => 'TOK';
  c.short = x => String(x).slice(0, 8);
  c.setTimeout = (fn, ms) => setTimeout(fn, Math.min(ms || 0, 1));
  c.clearTimeout = clearTimeout;
  D.getPool = async () => ({ account: 'rPOOLACC' });
  D.parseTxList = (txs) => txs.filter(tx => tx.priced).map(tx => ({ hash: tx.hash, ts: tx.ts, priceXRP: 1, amountXRP: 2, amountTok: 3, side: 'buy', maker: 'rPOOLACC' }));
  let snapshotAtPage3 = null;
  c.XRPL = { req: (r) => {
    if (!r.marker) return Promise.resolve({ result: { transactions: [{ hash: 'z1', ts: 3000 }], marker: 'm1' } });
    if (r.marker === 'm1') return Promise.resolve({ result: { transactions: [{ hash: 'z2', ts: 2000 }], marker: 'm2' } });
    if (!snapshotAtPage3) snapshotAtPage3 = JSON.parse(JSON.stringify(c.store['ammhist_rPOOLACC'] || null));
    return Promise.reject(new Error('socket closed'));
  } };
  const out = await D.ammTrades();
  assert.equal(out.length, 0, 'no priceable trades exist in this history');
  assert.ok(snapshotAtPage3, 'a bank existed BEFORE the failure — the checkpoint wrote it');
  assert.equal(snapshotAtPage3.state, 'interrupted');
  assert.equal(snapshotAtPage3.marker, 'm2', 'the cursor from two zero-swap pages was banked…');
  assert.deepEqual(snapshotAtPage3.data, [], '…even though the banked data is empty');
  assert.equal(c.store['ammhist_rPOOLACC'].marker, 'm2', 'the interrupted end state keeps the same cursor');
});

test('navigation pauses the scan at the next page boundary; returning resumes it to completion (round 5)', async () => {
  const c = dataCtx(async () => resp(200, {}));
  const D = c.Data;
  c.App = { tab: 'trades' };
  c.Chart = { _cc: {}, render() {} };
  c.TKSYM = () => 'TOK';
  c.short = x => String(x).slice(0, 8);
  c.setTimeout = (fn, ms) => setTimeout(fn, ms);   // REAL timers here — the pause lands during the 110ms page pacing
  c.clearTimeout = clearTimeout;
  D.getPool = async () => ({ account: 'rPOOLACC' });
  D.parseTxList = (txs) => txs.map(tx => ({ hash: tx.hash, ts: tx.ts, priceXRP: 1, amountXRP: 2, amountTok: 3, side: 'buy', maker: 'rPOOLACC' }));
  const calls = [];
  c.XRPL = { req: (r) => {
    calls.push(r.marker);
    if (!r.marker) return Promise.resolve({ result: { transactions: [{ hash: 'a1', ts: 3000 }], marker: 'm1' } });
    if (r.marker === 'm1') return Promise.resolve({ result: { transactions: [{ hash: 'a2', ts: 2000 }], marker: 'm2' } });
    return Promise.resolve({ result: { transactions: [{ hash: 'a3', ts: 1000, TransactionType: 'AMMCreate', validated: true, ledger_index: 93617825, meta: { TransactionResult: 'tesSUCCESS', AffectedNodes: [{ CreatedNode: { LedgerEntryType: 'AccountRoot', NewFields: { Account: 'rPOOLACC' } } }] } }], marker: null } });
  } };
  const run = D.ammTrades();
  for (let i = 0; i < 60 && calls.length < 1; i++) await new Promise(r => setTimeout(r, 5));
  c.token = { issuer: 'rOTHER', currency: 'OTOK' };   // the user switches tokens while page 1 paces
  const out1 = await run;
  assert.equal(calls.length, 1, 'page 2 was NEVER dispatched after navigation — the scan paused at the boundary');
  assert.equal(out1.length, 1, 'the one fully processed page is what the run returns');
  const paused = c.store['ammhist_rPOOLACC'];
  assert.equal(paused.state, 'interrupted', 'a pause is not a completion');
  assert.equal(paused.marker, 'm1', 'the pause persisted the last fully processed page\'s cursor');
  assert.equal(D._scan_rPOOLACC, false, 'locks released on pause');
  c.token = { issuer: 'rISSUER', currency: 'TOK' };   // the user comes back
  c.advance(21000);
  const before = calls.length;
  const out2 = await D.ammTrades();
  assert.equal(calls[before], 'm1', 'the resumed scan continues from the paused cursor');
  assert.equal(out2.length, 3, 'the full history lands after resume');
  assert.equal(c.store['ammhist_rPOOLACC'].state, 'complete');
  assert.equal(c.store['ammhist_rPOOLACC'].verified, 3);   // current proof standard (round 7): the resumed walk reached the creation transaction
});

// STALE CONTINUATION — DOT's REQUIRED test (audit order, post-PR #57), implemented
// exactly as specified: run A reaches a pending asynchronous request; A is cancelled
// by token reselection; A's outstanding request resolves with valid data; assert A
// performs ZERO checkpoint, completion, or freshen writes after losing ownership,
// and the current owner's durable checkpoint remains unchanged. Repeated with a
// terminal page. Deterministic deferred promises only — the page-2 dispatch is
// signalled by the transport stub itself, never by a timing sleep (the scan's own
// 110ms pacing is production flow, absorbed by awaiting the run). This supersedes
// Muse's first-draft behavior-pinning tests (commit 33d3365, in git history):
// where behavior and this requirement differ, the requirement is the audit's
// yardstick and the difference is the finding.
function staleCtx() {
  const c = dataCtx(async () => resp(200, {}));
  const D = c.Data;
  c.App = { tab: 'trades' };
  c.Chart = { _cc: {}, render() {} };
  c.TKSYM = () => 'TOK';
  c.short = x => String(x).slice(0, 8);
  c.setTimeout = (fn, ms) => setTimeout(fn, ms);   // production pacing runs on real timers; test synchronization never does
  c.clearTimeout = clearTimeout;
  D.getPool = async () => ({ account: 'rPOOLACC' });
  D.parseTxList = (txs) => txs.map(tx => ({ hash: tx.hash, ts: tx.ts, priceXRP: 1, amountXRP: 2, amountTok: 3, side: 'buy', maker: 'rPOOLACC' }));
  // The CURRENT OWNER's durable checkpoint, seeded before A ever runs (step 5's yardstick).
  c.store['ammhist_rPOOLB'] = { data: [{ hash: 'b1', ts: 5000, priceXRP: 1, amountXRP: 2, amountTok: 3, side: 'buy', maker: 'rPOOLB' }], ts: 1791239000000, state: 'interrupted', marker: 'mB', pages: 2, covOldestTx: 5000, covCreate: false, covCreateHash: null, covCreateLedger: null, covCreateValidated: false, bankCur: 'OTOK' };
  const ownerBefore = JSON.stringify(c.store['ammhist_rPOOLB']);
  // Write counter over the harness's localStorage adapter: every bank write A lands
  // after the switch is counted with the state it carried.
  const writes = [];
  const orig = c.localStorage;
  c.localStorage = {
    getItem: (k) => orig.getItem(k),
    removeItem: (k) => orig.removeItem(k),
    setItem: (k, v) => { if (k.includes('ammhist_')) { try { const p = JSON.parse(v); writes.push({ key: k, state: p.state, marker: p.marker || null, trades: (p.data || []).length }); } catch (e) { writes.push({ key: k, state: '?', marker: null, trades: -1 }); } } orig.setItem(k, v); },
  };
  const calls = [];
  let releasePage2, signalDispatch;
  const gate2 = new Promise(r => { releasePage2 = r; });
  const dispatched = new Promise(r => { signalDispatch = r; });
  return { c, D, writes, calls, ownerBefore, gate2, dispatched, releasePage2: (v) => releasePage2(v), signalDispatch };
}
function staleReq(h, page2) {
  return (r) => {
    h.calls.push(r.marker);
    if (!r.marker) return Promise.resolve({ result: { transactions: [{ hash: 'a1', ts: 3000 }], marker: 'm1' } });
    if (r.marker === 'm1') { h.signalDispatch(); return h.gate2; }   // page 2 parks IN FLIGHT on the deferred
    return Promise.resolve({ result: { transactions: [], marker: null } });
  };
}

test('stale continuation (DOT-required): after reselection, A performs ZERO bank writes and the current owner\'s checkpoint is unchanged — non-terminal page', async () => {
  const h = staleCtx(); const { c, D } = h;
  c.XRPL = { req: staleReq(h) };
  const run = D.ammTrades();
  await h.dispatched;   // A has reached the pending asynchronous request (step 1)
  c.token = { issuer: 'rOTHER', currency: 'OTOK' };   // cancel A + change ownership by reselection (step 2)
  const mark = h.writes.length;
  h.releasePage2({ result: { transactions: [{ hash: 'a2', ts: 2000 }], marker: 'm2' } });   // A's outstanding request resolves with valid data (step 3)
  await run;
  const late = h.writes.slice(mark);
  assert.equal(late.length, 0, 'A performed ' + late.length + ' bank write(s) after losing ownership (step 4): ' + JSON.stringify(late));   // step 4
  assert.equal(JSON.stringify(c.store['ammhist_rPOOLB']), h.ownerBefore, 'the current owner\'s durable checkpoint is unchanged (step 5)');   // step 5
  assert.equal(c.store['ammhist_rPOOLACC'], undefined, 'no durable record for A\'s pool was created by the stale continuation');
  assert.equal(h.calls.length, 2, 'the stale continuation dispatched no further page');
});

test('stale continuation (DOT-required): after reselection, A performs ZERO bank writes — terminal page, completion path (step 6)', async () => {
  const h = staleCtx(); const { c, D } = h;
  const createTx = { hash: 'c0', ts: 950, TransactionType: 'AMMCreate', validated: true, ledger_index: 93617825, meta: { TransactionResult: 'tesSUCCESS', AffectedNodes: [{ CreatedNode: { LedgerEntryType: 'AccountRoot', NewFields: { Account: 'rPOOLACC' } } }] } };
  c.XRPL = { req: staleReq(h) };
  const run = D.ammTrades();
  await h.dispatched;
  c.token = { issuer: 'rOTHER', currency: 'OTOK' };
  const mark = h.writes.length;
  h.releasePage2({ result: { transactions: [createTx], marker: null } });   // terminal page: exercises the completion path
  await run;
  const late = h.writes.slice(mark);
  assert.equal(late.length, 0, 'A performed ' + late.length + ' bank write(s) after losing ownership (step 4): ' + JSON.stringify(late));   // step 4
  assert.equal(JSON.stringify(c.store['ammhist_rPOOLB']), h.ownerBefore, 'the current owner\'s durable checkpoint is unchanged (step 5)');   // step 5
  assert.equal(c.store['ammhist_rPOOLACC'], undefined, 'no completion was banked by the stale continuation');
  assert.equal(h.calls.length, 2, 'the stale continuation dispatched no further page');
});

test('union persistence: legacy bank → new trade → odd-page pause → resume loses NOTHING (round 6, DOT acceptance)', async () => {
  const c = dataCtx(async () => resp(200, {}));
  const D = c.Data;
  c.App = { tab: 'trades' };
  c.Chart = { _cc: {}, render() {} };
  c.TKSYM = () => 'TOK';
  c.short = x => String(x).slice(0, 8);
  c.setTimeout = (fn, ms) => setTimeout(fn, ms);   // real timers — the pause lands in the page pacing
  c.clearTimeout = clearTimeout;
  const T = (hash, ts) => ({ hash, ts, priceXRP: 1, amountXRP: 2, amountTok: 3, side: 'buy', maker: 'rPOOLACC' });
  // DOT's reproduction setup: a legacy bank (complete, unproven), then a RESTART that fetches
  // a NEW trade on page 1 and pauses before page 2. Round 5 kept the old array by count and
  // saved the advanced cursor — the new trade was discarded permanently.
  c.store['ammhist_rPOOLACC'] = { data: [T('t3', 1000), T('t2', 2000), T('t1', 3000)], ts: c.now(), state: 'complete', marker: null, pages: 9 };
  D.getPool = async () => ({ account: 'rPOOLACC' });
  D.freshenFront = async (acct, have) => have;
  D.parseTxList = (txs) => txs.map(tx => T(tx.hash, tx.ts));
  const calls = [];
  c.XRPL = { req: (r) => {
    calls.push(r.marker);
    if (!r.marker) return Promise.resolve({ result: { transactions: [{ hash: 'tN', ts: 4000 }], marker: 'm1' } });
    return Promise.resolve({ result: { transactions: [{ hash: 't3', ts: 1000, TransactionType: 'AMMCreate', validated: true, ledger_index: 93617825, meta: { TransactionResult: 'tesSUCCESS', AffectedNodes: [{ CreatedNode: { LedgerEntryType: 'AccountRoot', NewFields: { Account: 'rPOOLACC' } } }] } }], marker: null } });
  } };
  const run = D.ammTrades();
  for (let i = 0; i < 60 && calls.length < 1; i++) await new Promise(r => setTimeout(r, 5));
  c.token = { issuer: 'rOTHER', currency: 'OTOK' };   // navigate away during page 1's pacing
  const out1 = await run;
  const paused = c.store['ammhist_rPOOLACC'];
  assert.equal(paused.data.map(t => t.hash).sort().join(','), 't1,t2,t3,tN', 'the paused bank holds the UNION — the new trade was NOT discarded…');   // join, not deepEqual: the banked array is VM-realm, its prototype differs
  assert.equal(paused.marker, 'm1', '…while the advanced cursor was saved alongside it (same walk, same record)');
  assert.equal(out1.length, 4);
  c.token = { issuer: 'rISSUER', currency: 'TOK' };
  c.advance(21000);
  const out2 = await D.ammTrades();
  assert.equal(out2.length, 4, 'after resume, every fetched trade survives');
  const done = c.store['ammhist_rPOOLACC'];
  assert.equal(done.state, 'complete');
  assert.equal(done.verified, 3, 'the completed walk earned its proof');
  assert.equal(done.covOldestTx, 1000, 'coverage chains across the pause: restart saw 4000, resume reached 1000');
});

test('a recent-range terminal response cannot certify full history (round 6, DOT blocker 2)', async () => {
  const c = dataCtx(async () => resp(200, {}));
  const D = c.Data;
  c.App = { tab: 'trades' };
  c.Chart = { _cc: {}, render() {} };
  c.TKSYM = () => 'TOK';
  c.short = x => String(x).slice(0, 8);
  c.setTimeout = (fn, ms) => setTimeout(fn, Math.min(ms || 0, 1));
  c.clearTimeout = clearTimeout;
  const recent = { hash: 'r1', ts: 9000, priceXRP: 1, amountXRP: 2, amountTok: 3, side: 'buy', maker: 'rPOOLACC' };
  // A resumable bank with NO coverage evidence; the resumed segment's only page is an EMPTY
  // terminal response. Round 5 stamped verified:2 with covOldestTx: null.
  c.store['ammhist_rPOOLACC'] = { data: [recent], ts: c.now(), state: 'interrupted', marker: 'mX' };
  D.getPool = async () => ({ account: 'rPOOLACC' });
  D.freshenFront = async (acct, have) => have;
  D.parseTxList = (txs) => txs;
  c.XRPL = { req: () => Promise.resolve({ result: { transactions: [] } }) };
  const out = await D.ammTrades();
  assert.equal(out.length, 1, 'the preserved trade survives (union)');
  const banked = c.store['ammhist_rPOOLACC'];
  assert.equal(banked.state, 'complete', 'the walk did terminate…');
  assert.equal(banked.verified, undefined, '…but NO proof was stamped — the range was never seen');
  assert.ok(!banked.covOldestTx, 'coverage stays empty, so the readers keep treating the bank as recoverable');
});

test('coverage chains across resumes, and a restart re-earns its own (round 6)', async () => {
  const c = dataCtx(async () => resp(200, {}));
  const D = c.Data;
  c.App = { tab: 'trades' };
  c.Chart = { _cc: {}, render() {} };
  c.TKSYM = () => 'TOK';
  c.short = x => String(x).slice(0, 8);
  c.setTimeout = (fn, ms) => setTimeout(fn, Math.min(ms || 0, 1));
  c.clearTimeout = clearTimeout;
  const T = (hash, ts) => ({ hash, ts, priceXRP: 1, amountXRP: 2, amountTok: 3, side: 'buy', maker: 'rPOOLACC' });
  D.getPool = async () => ({ account: 'rPOOLACC' });
  D.freshenFront = async (acct, have) => have;
  D.parseTxList = (txs) => txs.map(tx => T(tx.hash, tx.ts));
  // (a) Resume inherits the chain: the bank already proved coverage to 1500; this segment only
  // sees down to 3000 — the chain's claim stays 1500, and completion is verified.
  c.store['ammhist_rPOOLACC'] = { data: [T('x', 8000)], ts: c.now(), state: 'interrupted', marker: 'mY', covOldestTx: 1500, covCreate: true, covCreateHash: 'birthhash', covCreateLedger: 93617825, covCreateValidated: true, bankCur: 'TOK' };   // bankCur (round 10): a bank walked under a recorded, matching identity keeps its cursor; unrecorded/mismatched cursors are the untrusted ones
  c.XRPL = { req: () => Promise.resolve({ result: { transactions: [{ hash: 'y', ts: 3000 }], marker: null } }) };
  await D.ammTrades();
  let banked = c.store['ammhist_rPOOLACC'];
  assert.equal(banked.covOldestTx, 1500, 'the resumed completion keeps the chain coverage (not reset to this segment)');
  assert.equal(banked.verified, 3, 'creation evidence inherited through the chain earns current proof');
});

test('a restart re-earns its own coverage — stale legacy coverage is not inherited (round 6)', async () => {
  const c = dataCtx(async () => resp(200, {}));
  const D = c.Data;
  c.App = { tab: 'trades' };
  c.Chart = { _cc: {}, render() {} };
  c.TKSYM = () => 'TOK';
  c.short = x => String(x).slice(0, 8);
  c.setTimeout = (fn, ms) => setTimeout(fn, Math.min(ms || 0, 1));
  c.clearTimeout = clearTimeout;
  const T = (hash, ts) => ({ hash, ts, priceXRP: 1, amountXRP: 2, amountTok: 3, side: 'buy', maker: 'rPOOLACC' });
  D.getPool = async () => ({ account: 'rPOOLACC' });
  D.freshenFront = async (acct, have) => have;
  D.parseTxList = (txs) => txs.map(tx => T(tx.hash, tx.ts));
  // A legacy bank carrying a STALE coverage value (100) it never proved to this build. The
  // re-proof restart must replace it with its own oldest-seen — not inherit the claim.
  c.store['ammhist_rPOOLACC'] = { data: [T('x', 8000)], ts: c.now(), state: 'complete', marker: null, covOldestTx: 100 };
  c.XRPL = { req: () => Promise.resolve({ result: { transactions: [{ hash: 'n', ts: 950, TransactionType: 'AMMCreate', validated: true, ledger_index: 93617825, meta: { TransactionResult: 'tesSUCCESS', AffectedNodes: [{ CreatedNode: { LedgerEntryType: 'AccountRoot', NewFields: { Account: 'rPOOLACC' } } }] } }], marker: null } }) };
  const out = await D.ammTrades();
  const banked = c.store['ammhist_rPOOLACC'];
  assert.equal(out.length, 2, 'the restart still unions the preserved trades');
  assert.equal(banked.covOldestTx, 950, 'coverage is the restart\u2019s own oldest-seen — the stale 100 was not inherited');
  assert.equal(banked.verified, 3);
});

test('a nonempty recent-only terminal page cannot earn current proof (round 7, DOT repro)', async () => {
  const c = dataCtx(async () => resp(200, {}));
  const D = c.Data;
  c.App = { tab: 'trades' };
  c.Chart = { _cc: {}, render() {} };
  c.TKSYM = () => 'TOK';
  c.short = x => String(x).slice(0, 8);
  c.setTimeout = (fn, ms) => setTimeout(fn, Math.min(ms || 0, 1));
  c.clearTimeout = clearTimeout;
  D.getPool = async () => ({ account: 'rPOOLACC' });
  D.freshenFront = async (acct, have) => have;
  D.parseTxList = (txs) => txs.map(tx => ({ hash: tx.hash, ts: tx.ts, priceXRP: 1, amountXRP: 2, amountTok: 3, side: 'buy', maker: 'rPOOLACC' }));
  // DOT's round-6 reproduction: ONE recent transaction, no marker, terminal. Under the
  // round-6 non-null gate this earned verified:2 — a transaction was seen. It never went
  // anywhere NEAR the pool's creation, so under the creation-boundary standard it must not.
  c.XRPL = { req: () => Promise.resolve({ result: { transactions: [{ hash: 'recent1', ts: 9000 }], marker: null } }) };
  const out = await D.ammTrades();
  assert.equal(out.length, 1);
  const banked = c.store['ammhist_rPOOLACC'];
  assert.equal(banked.state, 'complete', 'the walk terminated and banked its data…');
  assert.equal(banked.verified, undefined, '…but earned NO proof — the creation boundary was never reached');
  assert.equal(banked.covCreate, false);
  assert.equal(banked.covOldestTx, 9000, 'coverage honestly records the shallow reach');
});

test('a verified:2 bank cannot bypass re-proof under the current standard (round 7, DOT upgrade repro)', async () => {
  const c = dataCtx(async () => resp(200, {}));
  const D = c.Data;
  c.App = { tab: 'trades' };
  c.Chart = { _cc: {}, render() {} };
  c.TKSYM = () => 'TOK';
  c.short = x => String(x).slice(0, 8);
  c.setTimeout = (fn, ms) => setTimeout(fn, Math.min(ms || 0, 1));
  c.clearTimeout = clearTimeout;
  const T = (hash, ts) => ({ hash, ts, priceXRP: 1, amountXRP: 2, amountTok: 3, side: 'buy', maker: 'rPOOLACC' });
  // Michael's actual v135/v136 bank shape: fresh, 'complete', OLD-standard stamp, cov null.
  // Round 6's readers trusted it and made zero history requests.
  c.store['ammhist_rPOOLACC'] = { data: [T('old', 500)], ts: c.now(), state: 'complete', marker: null, verified: 2, covOldestTx: null };
  D.getPool = async () => ({ account: 'rPOOLACC' });
  D.freshenFront = async (acct, have) => have;
  D.parseTxList = (txs) => txs.map(tx => T(tx.hash, tx.ts));
  const calls = [];
  c.XRPL = { req: (r) => {
    calls.push(r.marker);
    if (!r.marker) return Promise.resolve({ result: { transactions: [{ hash: 'n1', ts: 2000 }], marker: 'mA' } });
    return Promise.resolve({ result: { transactions: [{ hash: 'birth', ts: 400, TransactionType: 'AMMCreate', validated: true, ledger_index: 93617825, meta: { TransactionResult: 'tesSUCCESS', AffectedNodes: [{ CreatedNode: { LedgerEntryType: 'AccountRoot', NewFields: { Account: 'rPOOLACC' } } }] } }], marker: null } });
  } };
  const out = await D.ammTrades();
  assert.equal(calls.length, 2, 'the old stamp did NOT short-circuit — a real re-proof walk ran');
  assert.equal(out.length, 3, 'preserved trades union with the re-proof walk');
  const banked = c.store['ammhist_rPOOLACC'];
  assert.equal(banked.verified, 3, 'the re-proof reached the creation boundary and earned current proof');
  assert.equal(banked.covCreate, true);
  assert.equal(banked.covOldestTx, 400);
});

test('creation evidence: failed or foreign AMMCreate cannot establish creation; the pool\u2019s own successful one can (round 8, DOT fixtures)', async () => {
  const mk = () => {
    const c = dataCtx(async () => resp(200, {}));
    const D = c.Data;
    c.App = { tab: 'trades' };
    c.Chart = { _cc: {}, render() {} };
    c.TKSYM = () => 'TOK';
    c.short = x => String(x).slice(0, 8);
    c.setTimeout = (fn, ms) => setTimeout(fn, Math.min(ms || 0, 1));
    c.clearTimeout = clearTimeout;
    D.getPool = async () => ({ account: 'rPOOLACC' });
    D.freshenFront = async (acct, have) => have;
    D.parseTxList = (txs) => txs.map(tx => ({ hash: tx.hash, ts: tx.ts, priceXRP: 1, amountXRP: 2, amountTok: 3, side: 'buy', maker: 'rPOOLACC' }));
    return { c, D };
  };
  const createdNode = (account) => ({ CreatedNode: { LedgerEntryType: 'AccountRoot', NewFields: { Account: account } } });
  // (a) FAILED create — even one NAMING this account creates nothing.
  {
    const { c, D } = mk();
    c.XRPL = { req: () => Promise.resolve({ result: { transactions: [{ hash: 'failcreate', ts: 500, TransactionType: 'AMMCreate', validated: true, ledger_index: 93617825, meta: { TransactionResult: 'tecUNFUNDED_AMM', AffectedNodes: [createdNode('rPOOLACC')] } }], marker: null } }) };
    await D.ammTrades();
    const b = c.store['ammhist_rPOOLACC'];
    assert.equal(b.state, 'complete');
    assert.equal(b.verified, undefined, 'a failed AMMCreate establishes nothing');
    assert.equal(b.covCreate, false);
  }
  // (b) FOREIGN create — a successful AMMCreate that borned a DIFFERENT pool's account.
  {
    const { c, D } = mk();
    c.XRPL = { req: () => Promise.resolve({ result: { transactions: [{ hash: 'foreign', ts: 500, TransactionType: 'AMMCreate', validated: true, ledger_index: 93617825, meta: { TransactionResult: 'tesSUCCESS', AffectedNodes: [createdNode('rOTHERPOOL')] } }], marker: null } }) };
    await D.ammTrades();
    const b = c.store['ammhist_rPOOLACC'];
    assert.equal(b.verified, undefined, 'another pool\u2019s creation is not this pool\u2019s beginning');
    assert.equal(b.covCreate, false);
  }
  // (c) THE POOL'S OWN successful creation — earns proof, and the evidence is persisted.
  {
    const { c, D } = mk();
    c.XRPL = { req: () => Promise.resolve({ result: { transactions: [{ hash: 'birth', ts: 500, ledger_index: 93617825, TransactionType: 'AMMCreate', validated: true, ledger_index: 93617825, meta: { TransactionResult: 'tesSUCCESS', AffectedNodes: [createdNode('rPOOLACC')] } }], marker: null } }) };
    await D.ammTrades();
    const b = c.store['ammhist_rPOOLACC'];
    assert.equal(b.verified, 3, 'the matching successful creation earns current proof');
    assert.equal(b.covCreate, true);
    assert.equal(b.covCreateHash, 'birth', 'the matched creation hash is persisted with the proof');
    assert.equal(b.covCreateLedger, 93617825, '…and its ledger');
    assert.equal(b.covCreateValidated, true, '…and its validation evidence');
  }
});

test('creation evidence survives a pause and chains into the resumed completion (round 8)', async () => {
  const c = dataCtx(async () => resp(200, {}));
  const D = c.Data;
  c.App = { tab: 'trades' };
  c.Chart = { _cc: {}, render() {} };
  c.TKSYM = () => 'TOK';
  c.short = x => String(x).slice(0, 8);
  c.setTimeout = (fn, ms) => setTimeout(fn, ms);   // real timers — pause lands in the pacing
  c.clearTimeout = clearTimeout;
  const T = (hash, ts) => ({ hash, ts, priceXRP: 1, amountXRP: 2, amountTok: 3, side: 'buy', maker: 'rPOOLACC' });
  D.getPool = async () => ({ account: 'rPOOLACC' });
  D.freshenFront = async (acct, have) => have;
  D.parseTxList = (txs) => txs.map(tx => T(tx.hash, tx.ts));
  const calls = [];
  c.XRPL = { req: (r) => {
    calls.push(r.marker);
    if (!r.marker) return Promise.resolve({ result: { transactions: [{ hash: 'birth', ts: 500, ledger_index: 93617825, TransactionType: 'AMMCreate', validated: true, ledger_index: 93617825, meta: { TransactionResult: 'tesSUCCESS', AffectedNodes: [{ CreatedNode: { LedgerEntryType: 'AccountRoot', NewFields: { Account: 'rPOOLACC' } } }] } }], marker: 'm1' } });
    return Promise.resolve({ result: { transactions: [{ hash: 'tail', ts: 300 }], marker: null } });
  } };
  const run = D.ammTrades();
  for (let i = 0; i < 60 && calls.length < 1; i++) await new Promise(r => setTimeout(r, 5));
  c.token = { issuer: 'rOTHER', currency: 'OTOK' };   // navigate away after the creation page
  await run;
  const paused = c.store['ammhist_rPOOLACC'];
  assert.equal(paused.covCreate, true, 'the pause banks the creation claim…');
  assert.equal(paused.covCreateHash, 'birth', '…WITH its evidence');
  c.token = { issuer: 'rISSUER', currency: 'TOK' };
  c.advance(21000);
  await D.ammTrades();
  const done = c.store['ammhist_rPOOLACC'];
  assert.equal(done.state, 'complete');
  assert.equal(done.verified, 3, 'the resumed completion inherits the evidence and earns proof');
  assert.equal(done.covCreateHash, 'birth');
});

test('creation evidence envelopes: API v2 entry hash earns proof; validated:false never does; missing evidence re-proves (round 9, DOT fixtures)', async () => {
  const mk = () => {
    const c = dataCtx(async () => resp(200, {}));
    const D = c.Data;
    c.App = { tab: 'trades' };
    c.Chart = { _cc: {}, render() {} };
    c.TKSYM = () => 'TOK';
    c.short = x => String(x).slice(0, 8);
    c.setTimeout = (fn, ms) => setTimeout(fn, Math.min(ms || 0, 1));
    c.clearTimeout = clearTimeout;
    D.getPool = async () => ({ account: 'rPOOLACC' });
    D.freshenFront = async (acct, have) => have;
    D.parseTxList = (txs) => [];
    return { c, D };
  };
  const metaFor = (account) => ({ TransactionResult: 'tesSUCCESS', AffectedNodes: [{ CreatedNode: { LedgerEntryType: 'AccountRoot', NewFields: { Account: account } } }] });
  // (a) API v2 envelope: the hash and ledger live on the ENTRY, the transaction is tx_json.
  // Round 8 read only the inner hash and lost it — proof could never be earned on v2 nodes.
  {
    const { c, D } = mk();
    const entry = { tx_json: { TransactionType: 'AMMCreate', date: 800000000 }, hash: 'V2BIRTH', ledger_index: 93617825, validated: true, meta: metaFor('rPOOLACC') };
    c.XRPL = { req: () => Promise.resolve({ result: { transactions: [entry] } }) };
    await D.ammTrades();
    const b = c.store['ammhist_rPOOLACC'];
    assert.equal(b.verified, 3, 'the v2 envelope earns proof');
    assert.equal(b.covCreateHash, 'V2BIRTH', 'the hash was read from the entry, where v2 puts it');
    assert.equal(b.covCreateLedger, 93617825);
    assert.equal(b.covCreateValidated, true);
  }
  // (b) Explicitly UNVALIDATED creation — both layers marked false — never qualifies.
  {
    const { c, D } = mk();
    const entry = { tx: { TransactionType: 'AMMCreate', hash: 'UNVAL', ledger_index: 93617825, validated: false, date: 800000000 }, validated: false, meta: metaFor('rPOOLACC') };
    c.XRPL = { req: () => Promise.resolve({ result: { transactions: [entry] } }) };
    await D.ammTrades();
    const b = c.store['ammhist_rPOOLACC'];
    assert.equal(b.state, 'complete');
    assert.equal(b.verified, undefined, 'unvalidated creation evidence earns nothing');
    assert.equal(b.covCreate, false);
  }
  // (c) A bank stamped 3 but MISSING evidence items must re-prove — the predicate judges the
  // record, not the stamp (acceptance: missing required evidence triggers re-proof).
  {
    const { c, D } = mk();
    c.store['ammhist_rPOOLACC'] = { data: [], ts: c.now(), state: 'complete', marker: null, verified: 3, covCreate: true, covCreateHash: 'birth' };   // no ledger, no coverage, no validation
    let calls = 0;
    c.XRPL = { req: () => { calls++; return Promise.resolve({ result: { transactions: [] } }); } };
    await D.ammTrades();
    assert.ok(calls > 0, 'the scan ran — the incomplete evidence set did not bypass re-proof');
  }
});

test('currency correction → pause → reload/resume: the scan parses with the POOL asset currency, no pages skipped, trades survive (round 10, DOT ticket)', async () => {
  // Fixtures in the parser's own terms: a Payment whose meta moves the pool's XMEME trustline
  // AND the pool's XRP balance (opposite directions) prices as a trade — but ONLY when the
  // parser looks for currency 'XMEME' (the ledger string), never for the label '$XMEME'.
  const swap = (hash, date, tokPrev, tokNew, xrpPrev, xrpNew) => ({ tx: { TransactionType: 'Payment', Account: 'rTRADER', hash, validated: true, ledger_index: 93617000, date, Fee: '10' }, meta: { TransactionResult: 'tesSUCCESS', AffectedNodes: [
    { ModifiedNode: { LedgerEntryType: 'RippleState', FinalFields: { Balance: { currency: 'XMEME', value: String(tokNew), issuer: 'rTRADER' }, LowLimit: { currency: 'XMEME', value: '0', issuer: 'rPOOLACC' }, HighLimit: { currency: 'XMEME', value: '1000000', issuer: 'rTRADER' } }, PreviousFields: { Balance: { currency: 'XMEME', value: String(tokPrev), issuer: 'rTRADER' } } } },
    { ModifiedNode: { LedgerEntryType: 'AccountRoot', FinalFields: { Account: 'rPOOLACC', Balance: String(xrpNew) }, PreviousFields: { Balance: String(xrpPrev) } } } ] } });
  const birth = { tx: { TransactionType: 'AMMCreate', hash: 'realbirth', validated: true, ledger_index: 93617825, date: 788000000 }, meta: { TransactionResult: 'tesSUCCESS', AffectedNodes: [{ CreatedNode: { LedgerEntryType: 'AccountRoot', NewFields: { Account: 'rPOOLACC' } } }] } };
  const page1 = [swap('sw-a', 800020000, 100, 130, 500000000, 500300000)];   // pool: +30 XMEME, +0.3 XRP
  const page2 = [swap('sw-b', 800010000, 100, 70, 500300000, 500150000), birth];   // pool: −30 XMEME, −0.15 XRP + the creation
  const phases = [];
  const mk = (phase) => {
    const c = dataCtx(async () => resp(200, {}));
    const D = c.Data;
    c.App = { tab: 'trades' };
    c.Chart = { _cc: {}, render() {} };
    c.TKSYM = () => '$XMEME';
    c.short = x => String(x).slice(0, 8);
    c.setTimeout = (fn, ms) => setTimeout(fn, Math.min(ms || 0, 1));
    c.clearTimeout = clearTimeout;
    c.token = { issuer: 'rISSUER', currency: '$XMEME' };   // the APP's label — the defect's input
    D.getPool = async () => ({ account: 'rPOOLACC', raw: { amount: '500000000', amount2: { currency: 'XMEME', issuer: 'rISSUER', value: '90000' }, account: 'rPOOLACC', trading_fee: 500, lp_token: { currency: 'LPX', issuer: 'rPOOLACC', value: '100' } } });   // the pool's ACTUAL asset: plain 'XMEME'
    D.freshenFront = async (acct, have) => have;
    // NOTE: D.parseTxList is deliberately NOT stubbed — the real parser must do this test.
    const markers = [];
    c.XRPL = { req: (req) => { const m = (req.params && req.params[0] && req.params[0].marker) || (req.marker) || null; markers.push(m); if (phase === 1) { if (!m) { setTimeout(() => { c.App.tab = 'home'; }, 0); return Promise.resolve({ result: { transactions: page1, marker: 'mA' } }); } return Promise.resolve({ result: { transactions: page2 } }); } return Promise.resolve({ result: { transactions: page2 } }); } };
    phases.push(markers);
    return { c, D, markers };
  };
  // ── Run 1 (fresh): page 1 parses under the pool's currency, then navigation pauses the walk.
  const r1 = mk(1);
  const out1 = await r1.D.ammTrades();
  assert.equal(out1.length, 1, 'page 1 yielded its trade — parsed as XMEME, not as the $XMEME label');
  assert.equal(out1[0].hash, 'sw-a');
  const b1 = r1.c.store['ammhist_rPOOLACC'];
  assert.equal(b1.state, 'interrupted');
  assert.equal(b1.marker, 'mA', 'the pause banked its cursor');
  assert.equal(b1.bankCur, 'XMEME', '…stamped with the RESOLVED identity that walked it');
  // ── Run 2 (reload: fresh context; the phase-1 bank is carried into the new context's store).
  const keep = r1.c.store['ammhist_rPOOLACC'];
  const r2 = mk(2);
  r2.c.store['ammhist_rPOOLACC'] = keep;   // lsGet reads the context's own store object — carry the record in, don't swap the object
  const out2 = await r2.D.ammTrades();
  assert.equal(r2.markers[0], 'mA', 'the resume continued from the banked cursor — page 1 was NOT re-walked');
  assert.equal(out2.length, 2, 'both trades present after resume — nothing skipped, nothing lost');
  const b2 = r2.c.store['ammhist_rPOOLACC'];
  assert.equal(b2.state, 'complete');
  assert.equal(b2.bankCur, 'XMEME');
  assert.equal(b2.verified, 3, 'the completed walk earned proof under the resolved identity');
});

test('untrusted cursor: a bank walked under an unrecorded currency restarts — trades preserved, skipped pages recovered (round 10)', async () => {
  const c = dataCtx(async () => resp(200, {}));
  const D = c.Data;
  c.App = { tab: 'trades' };
  c.Chart = { _cc: {}, render() {} };
  c.TKSYM = () => '$XMEME';
  c.short = x => String(x).slice(0, 8);
  c.setTimeout = (fn, ms) => setTimeout(fn, Math.min(ms || 0, 1));
  c.clearTimeout = clearTimeout;
  c.token = { issuer: 'rISSUER', currency: '$XMEME' };
  D.getPool = async () => ({ account: 'rPOOLACC', raw: { amount: '500000000', amount2: { currency: 'XMEME', issuer: 'rISSUER', value: '90000' }, account: 'rPOOLACC' } });
  D.freshenFront = async (acct, have) => have;
  const swap = (hash, date, tokPrev, tokNew, xrpPrev, xrpNew) => ({ tx: { TransactionType: 'Payment', Account: 'rTRADER', hash, validated: true, ledger_index: 93617000, date, Fee: '10' }, meta: { TransactionResult: 'tesSUCCESS', AffectedNodes: [
    { ModifiedNode: { LedgerEntryType: 'RippleState', FinalFields: { Balance: { currency: 'XMEME', value: String(tokNew), issuer: 'rTRADER' }, LowLimit: { currency: 'XMEME', value: '0', issuer: 'rPOOLACC' }, HighLimit: { currency: 'XMEME', value: '1000000', issuer: 'rTRADER' } }, PreviousFields: { Balance: { currency: 'XMEME', value: String(tokPrev), issuer: 'rTRADER' } } } },
    { ModifiedNode: { LedgerEntryType: 'AccountRoot', FinalFields: { Account: 'rPOOLACC', Balance: String(xrpNew) }, PreviousFields: { Balance: String(xrpPrev) } } } ] } });
  // A legacy bank: one preserved trade, a cursor banked mid-history, NO bankCur recorded.
  c.store['ammhist_rPOOLACC'] = { data: [{ hash: 'kept', ts: 1747000000000, priceXRP: 0.01, amountXRP: 1, amountTok: 100, side: 'buy', maker: 'rTRADER' }], ts: c.now(), state: 'interrupted', marker: 'mOLD', pages: 9 };
  const markers = [];
  c.XRPL = { req: (req) => { const m = (req.params && req.params[0] && req.params[0].marker) || (req.marker) || null; markers.push(m); if (!m) return Promise.resolve({ result: { transactions: [swap('sw-new', 800020000, 100, 130, 500000000, 500300000)], marker: 'mA' } }); return Promise.resolve({ result: { transactions: [] } }); } };
  const out = await D.ammTrades();
  assert.equal(markers[0], null, 'the first request carried NO marker — the untrusted cursor was discarded and the walk restarted');
  assert.ok(out.some(t => t.hash === 'kept'), 'the preserved trade survived the restart');
  assert.ok(out.some(t => t.hash === 'sw-new'), 'the restarted walk re-covered the pages the bad cursor had skipped');
  assert.equal(c.store['ammhist_rPOOLACC'].bankCur, 'XMEME', 'the new bank records the resolved identity');
});

test('completed-bank identity migration: missing or wrong bankCur recovers; matching identity + valid proof stays cached (round 11, DOT acceptance)', async () => {
  const proof = { verified: 3, covCreate: true, covCreateHash: 'birth', covCreateLedger: 93617825, covOldestTx: 1700000000000, covCreateValidated: true };
  const kept = { hash: 'kept', ts: 1747000000000, priceXRP: 0.01, amountXRP: 1, amountTok: 100, side: 'buy', maker: 'rTRADER' };
  const mk = (bank) => {
    const c = dataCtx(async () => resp(200, {}));
    const D = c.Data;
    c.App = { tab: 'trades' };
    c.Chart = { _cc: {}, render() {} };
    c.TKSYM = () => '$XMEME';
    c.short = x => String(x).slice(0, 8);
    c.setTimeout = (fn, ms) => setTimeout(fn, Math.min(ms || 0, 1));
    c.clearTimeout = clearTimeout;
    c.token = { issuer: 'rISSUER', currency: '$XMEME' };
    D.getPool = async () => ({ account: 'rPOOLACC', raw: { amount: '500000000', amount2: { currency: 'XMEME', issuer: 'rISSUER', value: '90000' }, account: 'rPOOLACC' } });
    D.freshenFront = async (acct, have) => have;
    D.parseTxList = () => [];
    if (bank) c.store['ammhist_rPOOLACC'] = bank;
    let calls = 0;
    c.XRPL = { req: () => { calls++; return Promise.resolve({ result: { transactions: [] } }); } };
    return { c, D, calls: () => calls };
  };
  // (a) DOT's repro: fresh completed legacy bank, valid proof, NO bankCur → recovery must run.
  {
    const { c, D, calls } = mk({ data: [kept], ts: 1791239000000, state: 'complete', marker: null, ...proof });
    const out = await D.ammTrades();
    assert.ok(calls() > 0, 'a completed bank without bankCur is untrusted — the recovery walk ran');
    assert.ok(out.some(t => t.hash === 'kept'), 'its trades were preserved through the recovery');
    assert.equal(c.store['ammhist_rPOOLACC'].bankCur, 'XMEME', 'the recovered bank records the resolved identity');
  }
  // (b) Completed bank recorded under the WRONG currency → recovery runs.
  {
    const { D, calls } = mk({ data: [kept], ts: 1791239000000, state: 'complete', marker: null, ...proof, bankCur: 'OTHER' });
    await D.ammTrades();
    assert.ok(calls() > 0, 'a wrong-currency completed bank re-proves');
  }
  // (c) Matching identity + valid proof → served from cache, ZERO history requests.
  {
    const { D, calls } = mk({ data: [kept], ts: 1791239000000, state: 'complete', marker: null, ...proof, bankCur: 'XMEME' });
    const out = await D.ammTrades();
    assert.equal(calls(), 0, 'matching identity with valid proof stays cached — no unnecessary scan');
    assert.equal(out.length, 1);
    assert.equal(out[0].hash, 'kept');
  }
});
