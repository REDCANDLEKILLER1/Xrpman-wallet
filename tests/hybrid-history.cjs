'use strict';
/* Hybrid history lane (2026-11-26) — range splitting at the XRPLA sealed boundary
 * (108284000), seam stitching order/dedupe, gateway page-size clamp, gateway-error
 * fallback, and the seed-adoption regression: the production caller passes the HEX
 * currency form as scanCode, which the old manifest guard always refused.
 * Slices are extracted from index.html so the REAL shipped code is what runs. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const B = 108284000;
const J = (v) => JSON.parse(JSON.stringify(v));   // normalize VM-realm values for deepEqual

function sliceBetween(startMarker, endMarker) {
  const a = HTML.indexOf(startMarker);
  assert.ok(a >= 0, 'start marker missing: ' + startMarker);
  const b = HTML.indexOf(endMarker, a);
  assert.ok(b > a, 'end marker missing after start: ' + endMarker);
  return HTML.slice(a, b + endMarker.length);
}
function sliceObject(name, endMarker) {
  const a = HTML.indexOf('const ' + name + ' = {');
  assert.ok(a >= 0, name + ' missing');
  const b = HTML.indexOf(endMarker, a);
  assert.ok(b > a, name + ' end marker missing');
  return HTML.slice(a, b);
}
const PROOF = sliceBetween('/* PROOF-PREDICATE:BEGIN', '/* PROOF-PREDICATE:END */');
const HYBRID = sliceBetween('/* HYBRID:BEGIN */', '/* HYBRID:END */');
const DATA = (() => { const a = HTML.indexOf('const Data = {'); const b = HTML.indexOf('const App = {', a); assert.ok(a >= 0 && b > a, 'Data slice bounds'); return HTML.slice(a, b); })();
const SEED = sliceBetween('/* SEED:BEGIN */', '/* SEED:END */');

const SEEDS_DIR = path.join(__dirname, '..', 'seeds');
const XRPMAN_HEX = '245852504D414E00000000000000000000000000';
const CORN_HEX = '434F524E00000000000000000000000000000000';

function hybridCtx(extra) {
  const ctx = {
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    performance: { now: () => Date.now() },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    location: { href: 'https://clone.invalid/', origin: 'https://clone.invalid', protocol: 'https:' },
    addEventListener: () => {}, removeEventListener: () => {},
    DBG: { log() {}, info() {}, warn() {}, error() {} },
    now: () => Date.now(),
    PROOF,
  };
  Object.assign(ctx, extra || {});
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(PROOF + '\n' + HYBRID + '\n;this.__H = Hybrid; this.__G = Gateway;', ctx);
  return ctx;
}

/* ───────────────────────── range splitting ───────────────────────── */
test('split: range entirely inside the sealed range is one gateway segment', () => {
  const { __H: H } = hybridCtx();
  assert.deepEqual(J(H.splitRange(-1, B)), [{ lane: 'gateway', ledger_index_min: -1, ledger_index_max: B }]);
  assert.deepEqual(J(H.splitRange(50000, 90000000)), [{ lane: 'gateway', ledger_index_min: 50000, ledger_index_max: 90000000 }]);
  assert.deepEqual(J(H.splitRange(B, B)), [{ lane: 'gateway', ledger_index_min: B, ledger_index_max: B }]);
});
test('split: range entirely above the boundary is one public segment', () => {
  const { __H: H } = hybridCtx();
  assert.deepEqual(J(H.splitRange(B + 1, -1)), [{ lane: 'public', ledger_index_min: B + 1, ledger_index_max: -1 }]);
  assert.deepEqual(J(H.splitRange(109000000, 110000000)), [{ lane: 'public', ledger_index_min: 109000000, ledger_index_max: 110000000 }]);
});
test('split: a crossing range splits public-tail-first, gateway second, disjoint at the boundary', () => {
  const { __H: H } = hybridCtx();
  const segs = H.splitRange(-1, -1);
  assert.equal(segs.length, 2);
  assert.equal(segs[0].lane, 'public');
  assert.equal(segs[0].ledger_index_min, B + 1, 'public segment starts one past the sealed max — no overlap');
  assert.equal(segs[0].ledger_index_max, -1);
  assert.equal(segs[1].lane, 'gateway');
  assert.equal(segs[1].ledger_index_min, -1);
  assert.equal(segs[1].ledger_index_max, B, 'gateway segment ends exactly at the sealed max');
  const bounded = H.splitRange(100000000, 109000000);
  assert.deepEqual(J(bounded), [
    { lane: 'public', ledger_index_min: B + 1, ledger_index_max: 109000000 },
    { lane: 'gateway', ledger_index_min: 100000000, ledger_index_max: B },
  ]);
});

/* ───────────────────────── seam stitching ───────────────────────── */
const T = (hash, ts, extra) => Object.assign({ hash, ts, priceXRP: 1, amountXRP: 1, amountTok: 2, side: 'buy', maker: 'rM' }, extra || {});
test('stitch: merges both lanes ascending, seam duplicate by hash removed, order correct', () => {
  const { __H: H } = hybridCtx();
  const pub = [T('C', 300), T('B', 200)];
  const gw = [T('B', 200), T('A', 100)];           // 'B' re-appears at the seam
  const out = H.stitch([pub, gw]);
  assert.deepEqual(J(out.map(t => t.hash)), ['A', 'B', 'C']);
  assert.deepEqual(J(out.map(t => t.ts)), [100, 200, 300]);
});
test('stitch: hashless seam duplicate bridges one-for-one, distinct multiplicity preserved', () => {
  const { __H: H } = hybridCtx();
  const legacy = { hash: null, ts: 50, priceXRP: 1, amountXRP: 1, amountTok: 2, side: 'buy', maker: 'rM' };
  const out = H.stitch([[legacy, legacy], [Object.assign({}, legacy)]]);
  assert.equal(out.length, 2, 'two identical hashless in one part stay two; the cross-part copy is the seam dupe');
});
test('dedupeTrades: collapses a hash repeated inside one scan, keeps distinct trades', () => {
  const { __H: H } = hybridCtx();
  const out = H.dedupeTrades([T('X', 10), T('X', 10), T('Y', 20)]);
  assert.deepEqual(J(out.map(t => t.hash)), ['X', 'Y']);
});

/* ───────────────────────── gateway clamp ───────────────────────── */
test('clamp: account_tx through the gateway is capped at 200/page; the caller request is never mutated', () => {
  const { __H: H } = hybridCtx();
  const req = { command: 'account_tx', account: 'rX', limit: 400 };
  const out = H.clampRequest(req);
  assert.equal(out.limit, 200);
  assert.equal(req.limit, 400, 'original untouched — a public fallback re-issue keeps 400');
  assert.equal(H.clampRequest({ command: 'account_tx', limit: 150 }).limit, 150, 'under the cap passes through');
  assert.equal(H.clampRequest({ command: 'book_offers', limit: 999 }).limit, 200);
  assert.equal(H.clampLimit('account_tx', 400), 200);
  assert.equal(H.clampLimit('account_tx', 50), 50);
});

/* ───────────────────────── fallback ───────────────────────── */
test('fallback: a gateway page error re-issues the SAME page publicly and returns its result', async () => {
  const { __H: H } = hybridCtx();
  let pubCalls = 0;
  const out = await H.pageWithFallback({
    lane: 'gateway', request: { command: 'account_tx', marker: 'm1' },
    gatewayReq: async () => { throw new Error('502 Bad Gateway'); },
    publicReq: async (r) => { pubCalls++; return { result: { transactions: [], marker: r.marker } }; },
  });
  assert.equal(out.lane, 'public');
  assert.equal(out.fellBack, true);
  assert.equal(pubCalls, 1);
  assert.equal(out.res.result.marker, 'm1', 'the public retry carried the same page cursor');
});
test('fallback: gateway success never touches the public lane; public pages never touch the gateway', async () => {
  const { __H: H } = hybridCtx();
  let pub = 0, gw = 0;
  const ok = await H.pageWithFallback({ lane: 'gateway', request: {}, gatewayReq: async () => { gw++; return { result: { transactions: [1] } }; }, publicReq: async () => { pub++; return {}; } });
  assert.equal(ok.lane, 'gateway'); assert.equal(ok.fellBack, false); assert.equal(gw, 1); assert.equal(pub, 0);
  const direct = await H.pageWithFallback({ lane: 'public', request: {}, gatewayReq: async () => { gw++; }, publicReq: async () => { pub++; return { result: {} }; } });
  assert.equal(direct.lane, 'public'); assert.equal(pub, 1); assert.equal(gw, 1);
});
test('gateway circuit: after a failure the gateway reports unavailable (one failed page, not one per page)', async () => {
  const ctx = hybridCtx();
  ctx.__G._send = async () => { throw new Error('connect ECONNREFUSED'); };
  await assert.rejects(() => ctx.__G.req({ command: 'account_tx', account: 'rX', limit: 400 }), /ECONNREFUSED/);
  assert.equal(ctx.__G.available(), false, 'circuit open after the failure');
  await assert.rejects(() => ctx.__G.req({ command: 'account_tx', account: 'rX' }), /circuit open/);
});
test('gateway timeout: a request that never answers fails inside the timeout budget', async () => {
  // Stub at the FETCH level so the real _send (which owns the timeout race) runs.
  const ctx = hybridCtx({ fetch: async () => new Promise(() => {}), AbortController });   // fetch hangs forever
  ctx.__G.TIMEOUT_MS = 60;
  const t0 = Date.now();
  await assert.rejects(() => ctx.__G.req({ command: 'account_info', account: 'rX' }), /timed out/);
  assert.ok(Date.now() - t0 < 5000, 'timeout fired promptly, no wedge');
});
test('gateway dialect: _send translates {command,...} into the gateway HTTP dialect {method, params:[...]} and returns {result}', async () => {
  // Regression for the break-test finding: the gateway speaks {method, params}
  // JSON-RPC; the original xrpl.js-over-WSS transport sent {command,...} frames
  // the gateway rejected as malformed (without an id, so nothing ever matched).
  let seen = null;
  const ctx = hybridCtx({
    AbortController,
    fetch: async (url, opts) => {
      seen = { url, body: JSON.parse(opts.body) };
      return { ok: true, status: 200, json: async () => ({ id: seen.body.id, result: { status: 'success', transactions: [] } }) };
    },
  });
  const out = await ctx.__G.req({ command: 'account_tx', account: 'rX', limit: 400, ledger_index_max: B });
  assert.equal(seen.url, 'https://xrpla.dexrpl.xyz:8443', 'posts to the gateway HTTP lane');
  assert.equal(seen.body.method, 'account_tx');
  assert.deepEqual(seen.body.params, [{ account: 'rX', limit: 200, ledger_index_max: B }], 'params carried, limit clamped to 200 before sending');
  assert.equal(out.result.status, 'success');
});
test('gateway dialect: a gateway error result throws so the page falls back publicly', async () => {
  const ctx = hybridCtx({
    AbortController,
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ id: 1, result: { status: 'error', error: 'heavyRateLimited', error_message: 'slow down' } }) }),
  });
  await assert.rejects(() => ctx.__G.req({ command: 'account_tx', account: 'rX' }), /slow down/);
  assert.equal(ctx.__G.available(), false, 'circuit opened on the gateway error');
});

/* ───────────────── scan-level seam: the real Data.ammTrades ───────────────── */
function scanCtx() {
  const store = new Map();
  const ls = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  const pubReqs = [], gwReqs = [];
  // Public stub: the tail segment (min = B+1) has 2 pages; the legacy unbounded walk 1 page.
  const pubHandler = async (r) => {
    pubReqs.push(JSON.parse(JSON.stringify(r)));
    const tx = (hash, ledger, price) => ({ tx_json: { TransactionType: 'AMMOffer', hash, ledger_index: ledger, date: (ledger - B) }, meta: { delivered_amount: { currency: 'TOK', issuer: 'rISS', value: '2' }, AffectedNodes: [] }, validated: true });
    if (r.ledger_index_min === B + 1 && !r.marker) return { result: { transactions: [tx('TAIL2', B + 900, 2), tx('SEAM', B + 100, 1)], marker: 'pm1' } };
    if (r.ledger_index_min === B + 1 && r.marker === 'pm1') return { result: { transactions: [] } };
    return { result: { transactions: [] } };
  };
  const ctx = {
    console, setTimeout, clearTimeout, setInterval, clearInterval, Promise, Map, Set, JSON, Math, Date, Number, String, Array, Object, RegExp, Error,
    performance: { now: () => Date.now() },
    localStorage: ls,
    location: { href: 'https://clone.invalid/', origin: 'https://clone.invalid', protocol: 'https:' },
    addEventListener: () => {}, removeEventListener: () => {},
    document: { hidden: false, addEventListener: () => {} },
    DBG: { log() {}, info() {}, warn() {}, error() {} },
    CONFIG: { ammFeeBps: 0 },
    AMMSnap: { note() {} },
    Cfg: { ammMinIntervalMs: 0 },
    lsGet: (k, d) => { try { const v = ls.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    lsSet: (k, v) => { try { ls.setItem(k, JSON.stringify(v)); } catch (e) {} },
    lsDel: (k) => { try { ls.removeItem(k); } catch (e) {} },
    now: () => Date.now(),
    App: { tab: 'trades' },
    TK: () => ({ issuer: 'rISS', currency: 'TOK', ticker: 'TOK' }),
    TKSYM: () => '$TOK',
    short: (a) => String(a == null ? '' : a).slice(0, 10),
    curCode: (c) => !c || c === 'XRP' ? 'XRP' : (/^[0-9A-Fa-f]{40}$/.test(c) ? c.toUpperCase() : (c.length <= 3 ? c : (() => { let h = ''; for (let i = 0; i < c.length; i++) h += c.charCodeAt(i).toString(16).padStart(2, '0'); return h.toUpperCase().padEnd(40, '0'); })())),
    isAddr: (a) => typeof a === 'string' && /^r[1-9A-HJ-NP-Za-km-z]{24,34}$/.test(a),
    isTokenBal: () => false,
    poolAssetCode: () => null,
    ammXrpSide: () => 0,
    XRPL: { req: (r) => pubHandler(r) },
    // The REAL Gateway transport runs against this fake gateway HTTP lane —
    // dialect translation, clamp, heavy bucket, timeout race and circuit all
    // execute for real. The fake speaks the gateway's real dialect: it only
    // accepts {method, params:[...]} posts and answers {id, result}.
    AbortController,
    fetch: async (url, opts) => {
      assert.equal(url, 'https://xrpla.dexrpl.xyz:8443', 'gateway lane posts to the gateway HTTP endpoint');
      const body = JSON.parse(opts.body);
      assert.equal(typeof body.method, 'string', 'gateway dialect carries method, not command');
      const r = Object.assign({ command: body.method }, body.params[0]);
      gwReqs.push(JSON.parse(JSON.stringify(r)));
      const tx = (hash, ledger) => ({ tx_json: { TransactionType: 'AMMOffer', hash, ledger_index: ledger, date: (ledger - B) }, meta: { delivered_amount: { currency: 'TOK', issuer: 'rISS', value: '2' }, AffectedNodes: [] }, validated: true });
      let result;
      if (!r.marker) result = { transactions: [tx('SEAM', B - 50), tx('DEEP1', B - 5000)], marker: 'gm1' };
      else if (r.marker === 'gm1') result = { transactions: [tx('DEEP0', 40000)] };
      else result = { transactions: [] };
      return { ok: true, status: 200, json: async () => ({ id: body.id, result }) };
    },
  };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(PROOF + '\n' + HYBRID + '\n' + DATA + '\n;this.__D = Data;', ctx);
  return { ctx, pubReqs, gwReqs };
}

test('scan seam: a fresh scan walks public tail then gateway sealed range, stitches with no dupes, completes', async () => {
  const { ctx, pubReqs, gwReqs } = scanCtx();
  const D = ctx.__D;
  D.getPool = async () => ({ account: 'rPoolAcct1111111111111111111111', asset: { currency: 'TOK', issuer: 'rISS' }, asset2: 'XRP' });
  // parseTxList needs real swap shapes; feed it via the stubbed parse instead — the
  // seam logic under test is range routing + stitching, so parse to identity rows.
  D.parseTxList = (txs) => (txs || []).map(e => ({ hash: e.tx_json.hash, ts: e.tx_json.ledger_index, priceXRP: 1, amountXRP: 1, amountTok: 2, side: 'buy', maker: 'rM' }));
  const best = await D._ammTradesRun('rISS', 'TOK');
  assert.ok(Array.isArray(best), 'scan returned the banked series');
  const hashes = J(best.map(t => t.hash));
  assert.equal(new Set(hashes).size, hashes.length, 'no seam duplicates banked: ' + hashes.join(','));
  assert.ok(hashes.includes('TAIL2') && hashes.includes('DEEP0'), 'both lanes contributed: ' + hashes.join(','));
  assert.equal(hashes.filter(h => h === 'SEAM').length, 1, 'the seam trade appears exactly once');
  // Routing proof: public requests NEVER dip into the sealed range; gateway requests
  // NEVER exceed it and are clamped to 200/page.
  for (const r of pubReqs) assert.equal(r.ledger_index_min, B + 1, 'public page stayed in the tail');
  assert.ok(gwReqs.length >= 2, 'gateway walked its segment');
  for (const r of gwReqs) { assert.equal(r.ledger_index_max, B); assert.equal(r.limit, 200, 'gateway page clamped to 200'); }
});

/* ───────────── seed adoption regression: the HEX scanCode form ───────────── */
const XRPMAN_POOL = 'rMMeqjjxLKp2vDQhNKVt4985V4S4emgoqM';
const CORN_POOL = 'rhcYv85D3Pm3qyhUNqEByH8tbdj4rtG4cY';
function seedCtx() {
  // Mirrors tests/seed-loader.cjs's proven harness (real fetch-from-disk, real
  // DecompressionStream + WebCrypto) — the ONLY change vs production is the caller
  // argument: the hex scanCode the real scan passes.
  const store = {};
  const fetched = [];
  const fetchStub = async (url) => {
    fetched.push(url);
    const p = path.join(SEEDS_DIR, String(url).replace(/^seeds\//, ''));
    if (!fs.existsSync(p)) return { ok: false, status: 404, json: async () => { throw new Error('404'); }, arrayBuffer: async () => new ArrayBuffer(0) };
    const buf = fs.readFileSync(p);
    return { ok: true, status: 200, json: async () => JSON.parse(buf.toString('utf8')), arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
  };
  const ctx = vm.createContext({
    Map, Set, Promise, Date, Math, Number, JSON, Error, Array, Object, String, parseInt,
    Uint8Array, DataView, ArrayBuffer, Blob, Response, DecompressionStream, TextDecoder, TextEncoder, crypto,
    now: () => 1792800000000,
    TF_SEC: { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '6h': 21600, '24h': 86400, '7d': 604800 },
    lsGet: (k, d) => (k in store ? store[k] : d),
    lsSet: (k, v) => { store[k] = v; },
    DBG: { info: () => {}, warn: () => {}, error: () => {} },
    fetch: fetchStub,
  });
  vm.runInContext(PROOF + '\n' + SEED + '\nglobalThis.__S = Seed; globalThis.proofProven = proofProven;', ctx);
  return { ctx, fetched, store };
}

test('seed regression: the REAL caller scanCode is the 40-char HEX form — adoption must accept it and fetch chunks', async () => {
  const { ctx, fetched, store } = seedCtx();
  const S = ctx.__S;
  const rec = await S.maybeSeedBank(XRPMAN_POOL, XRPMAN_HEX, 'ammhist_' + XRPMAN_POOL);
  assert.ok(rec, 'seed bank adopted for the hex scanCode (pre-fix this returned null before any chunk fetch)');
  assert.equal(rec.data.length, 11895, 'the full $XRPMAN seed series banked');
  assert.equal(rec.state, 'complete');
  assert.equal(ctx.proofProven(rec), true, 'the adopted record satisfies the shared proof predicate');
  assert.ok(fetched.some(u => /chunk/.test(u)), 'a chunk was actually requested — the harness symptom was manifest-only');
  assert.ok(store['ammhist_' + XRPMAN_POOL], 'persisted to the bank key');
});
test('seed regression: CORN hex scanCode adopts its bank too', async () => {
  const { ctx } = seedCtx();
  const rec = await ctx.__S.maybeSeedBank(CORN_POOL, CORN_HEX, 'ammhist_' + CORN_POOL);
  assert.ok(rec && rec.data.length === 6919, 'CORN seed banked via hex form');
  assert.equal(rec.bankCur, CORN_HEX, 'the bank records the scan code as passed — downstream identity checks compare like-for-like');
});
test('seed guard still refuses a genuinely different currency (hex form)', async () => {
  const { ctx, fetched, store } = seedCtx();
  const EVIL_HEX = '4556494C00000000000000000000000000000000'; // "EVIL"
  const rec = await ctx.__S.maybeSeedBank(XRPMAN_POOL, EVIL_HEX, 'ammhist_' + XRPMAN_POOL);
  assert.equal(rec, null, 'a different asset is still refused');
  assert.equal(store['ammhist_' + XRPMAN_POOL], undefined, 'nothing banked');
  assert.ok(!fetched.some(u => /chunk/.test(u)), 'refusal happens before any chunk fetch');
});
test('seed _sameCurrency: forms agree across hex/text, disagree across assets', () => {
  const { ctx } = seedCtx();
  const S = ctx.__S;
  assert.equal(S._sameCurrency(XRPMAN_HEX, XRPMAN_HEX), true);
  assert.equal(S._sameCurrency(XRPMAN_HEX, '$XRPMAN'), true);
  assert.equal(S._sameCurrency(CORN_HEX, 'CORN'), true);
  assert.equal(S._sameCurrency(XRPMAN_HEX, CORN_HEX), false);
  assert.equal(S._sameCurrency(XRPMAN_HEX, 'CORN'), false);
});
