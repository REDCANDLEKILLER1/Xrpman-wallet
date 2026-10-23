// Seeded history (D+B): manifest identity + SHA-256 verification, packed-B chunk decode,
// seed-if-empty bank adoption judged by the app's own proofProven, the bank-budget tier gate,
// and seed candles for the deep tabs. Read-only VM-slice tests against the REAL seed artifacts
// shipped in seeds/ — never signs or submits.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const assert = require('node:assert/strict'), { test } = require('node:test');
const source = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'index.html'), 'utf8');
const SEEDS = path.join(__dirname, '..', 'seeds');

function slice(from, to) {
  const a = source.indexOf(from), b = source.indexOf(to, a);
  assert.ok(a > 0 && b > a, 'slice found: ' + from);
  return source.slice(a, b);
}

function seedCtx(opts = {}) {
  const store = {};
  const fetches = [];
  const logs = { info: [], warn: [] };
  const fetchStub = async (url) => {
    fetches.push(url);
    if (opts.fetchHook) opts.fetchHook(url, store);
    const p = path.join(SEEDS, url.replace(/^seeds\//, ''));
    if (!fs.existsSync(p)) return { ok: false, status: 404, json: async () => { throw new Error('404'); }, arrayBuffer: async () => new ArrayBuffer(0) };
    let buf = fs.readFileSync(p);
    if (opts.tamper && opts.tamper(url)) { buf = Buffer.from(buf); buf[buf.length - 20] ^= 0xff; }
    return {
      ok: true, status: 200,
      json: async () => JSON.parse(buf.toString('utf8')),
      arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
    };
  };
  const c = vm.createContext({
    Map, Set, Promise, Date, Math, Number, JSON, Error, Array, Object, String, parseInt,
    Uint8Array, DataView, ArrayBuffer, Blob, Response, DecompressionStream, TextDecoder, TextEncoder, crypto,
    now: () => 1792800000000,
    TF_SEC: { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '6h': 21600, '24h': 86400, '7d': 604800 },
    lsGet: (k, d) => (k in store ? store[k] : d),
    lsSet: (k, v) => { if (opts.lsSet) opts.lsSet(k, v, store); else store[k] = v; },
    DBG: { info: (m) => logs.info.push(m), warn: (m) => logs.warn.push(m), error: () => {} },
    fetch: fetchStub,
  });
  vm.runInContext(slice('/* PROOF-PREDICATE:BEGIN', '/* PROOF-PREDICATE:END */') + '\n' + slice('/* SEED:BEGIN */', '/* SEED:END */') + '\nglobalThis.Seed = Seed; globalThis.proofProven = proofProven;', c);
  c.store = store; c.fetches = fetches; c.logs = logs;
  return c;
}

const CORN_POOL = 'rhcYv85D3Pm3qyhUNqEByH8tbdj4rtG4cY';
const XRPMAN_POOL = 'rMMeqjjxLKp2vDQhNKVt4985V4S4emgoqM';
const XMEME_POOL = 'rpjYsu3wVMvjR4bwR9Y6caG5vyRbRUETry';
const RLUSD_POOL = 'rhWTXC2m2gGGA9WozUaoMm6kLAVPb1tcS3';
const manifestOf = (slug) => JSON.parse(fs.readFileSync(path.join(SEEDS, slug, 'manifest.json'), 'utf8'));
// The snapshot's first $XRPMAN trade (public ledger data — AMMCreate-era print, 2025-01-21).
const XRPMAN_FIRST = { ts: 1737501890000, priceXRP: 9.796999660736273e-7, amountTok: 3480309.398871362, amountXRP: 3.409659, side: 'sell', maker: 'rBPvNzGFdsUSWLWjP3DN9orAUqFExEPkYR' };

test('CORN: seed-if-empty banks the full verified series, judged proven by the shared predicate', async () => {
  const c = seedCtx();
  const man = manifestOf('corn');
  const rec = await c.Seed.maybeSeedBank(CORN_POOL, 'CORN', 'ammhist_' + CORN_POOL);
  assert.ok(rec, 'record returned');
  assert.equal(rec.state, 'complete');
  assert.equal(rec.data.length, 6919);
  assert.equal(rec.bankCur, 'CORN');
  assert.equal(rec.covCreateHash, man.source.proof.covCreateHash);
  assert.equal(rec.covOldestTx, man.source.proof.covOldestTx);
  assert.equal(c.proofProven(rec), true, 'the seeded record satisfies proofProven whole');
  assert.equal(rec.verified, 3);
  assert.ok(rec.seeded && rec.seeded.slug === 'corn', 'seeded provenance is marked on the record');
  assert.equal(rec.data[0].ts, man.coverage.oldestTs);
  assert.equal(rec.data[rec.data.length - 1].ts, man.coverage.newestTs);
  assert.equal(rec.data[0].hash, null, 'B-format records carry no per-trade hash');
  for (let i = 1; i < rec.data.length; i++) assert.ok(rec.data[i].ts >= rec.data[i - 1].ts, 'ascending at ' + i);
  assert.ok(c.store['ammhist_' + CORN_POOL], 'persisted to the bank key');
});

test('$XRPMAN: first seeded trade reproduces the snapshot’s first trade field-for-field (minus hash)', async () => {
  const c = seedCtx();
  const rec = await c.Seed.maybeSeedBank(XRPMAN_POOL, '$XRPMAN', 'ammhist_' + XRPMAN_POOL);
  assert.ok(rec);
  assert.equal(rec.data.length, 11895);
  assert.equal(c.proofProven(rec), true);
  const first = XRPMAN_FIRST;
  const t = rec.data[0];
  assert.equal(t.ts, first.ts); assert.equal(t.priceXRP, first.priceXRP);
  assert.equal(t.amountTok, first.amountTok); assert.equal(t.amountXRP, first.amountXRP);
  assert.equal(t.side, first.side); assert.equal(t.maker, first.maker);
});

test('currency guard: a seed whose manifest currency is not the resolved pool asset is refused', async () => {
  const c = seedCtx();
  const rec = await c.Seed.maybeSeedBank(CORN_POOL, 'WRONGCODE', 'ammhist_' + CORN_POOL);
  assert.equal(rec, null);
  assert.equal(c.store['ammhist_' + CORN_POOL], undefined, 'nothing banked');
});

test('XMEME: over the bank budget — no bank seed, and not one chunk is fetched', async () => {
  const c = seedCtx();
  const rec = await c.Seed.maybeSeedBank(XMEME_POOL, 'XMEME', 'ammhist_' + XMEME_POOL);
  assert.equal(rec, null);
  assert.equal(c.fetches.filter(u => u.includes('chunk-')).length, 0, 'tier gate fires before any chunk download');
  assert.equal(c.store['ammhist_' + XMEME_POOL], undefined);
});

test('XMEME candles: daily rows span the full seeded life and the hourly counts tie to the verified total', async () => {
  const c = seedCtx();
  const rows = await c.Seed.candles(XMEME_POOL, '24h');
  assert.ok(rows && rows.length > 900, 'daily rows across 942 days, got ' + (rows && rows.length));
  for (let i = 1; i < rows.length; i++) assert.ok(rows[i].time > rows[i - 1].time, 'strictly ascending');
  const doc = JSON.parse(fs.readFileSync(path.join(SEEDS, 'xmeme', 'candles.json'), 'utf8'));
  assert.equal(doc.candles.reduce((a, x) => a + x[6], 0), 1772499, 'hourly candle trade counts sum to the verified snapshot total');
  assert.equal(rows[0].time, Math.floor(doc.candles[0][0] / 86400000) * 86400);
  const wk = await c.Seed.candles(XMEME_POOL, '7d');
  assert.ok(wk && wk.length > 120, 'weekly resample across the full life');
});

test('tampered chunk: SHA-256 mismatch aborts the seed and banks nothing', async () => {
  const c = seedCtx({ tamper: (url) => url.includes('chunk-') });
  await assert.rejects(() => c.Seed.maybeSeedBank(CORN_POOL, 'CORN', 'ammhist_' + CORN_POOL), /SHA-256 mismatch/);
  assert.equal(c.store['ammhist_' + CORN_POOL], undefined, 'a failed seed never writes the bank');
});

test('tampered candles: SHA-256 mismatch rejects instead of serving bad history', async () => {
  const c = seedCtx({ tamper: (url) => url.includes('candles.json') });
  await assert.rejects(() => c.Seed.candles(CORN_POOL, '24h'), /SHA-256 mismatch/);
});

test('unseeded pool: no manifest, no fetches, nulls', async () => {
  const c = seedCtx();
  assert.equal(await c.Seed.maybeSeedBank('rUnknownPoolAcct', 'XXX', 'ammhist_x'), null);
  assert.equal(await c.Seed.candles('rUnknownPoolAcct', '24h'), null);
  assert.equal(c.fetches.length, 0);
});

// ── DOT correction ticket (PR #58 audit) ─────────────────────────────────────
const nodeCrypto = require('node:crypto');

test('integrity anchor: the app’s pinned manifest digests equal the shipped manifests’ SHA-256', async () => {
  const c = seedCtx();
  for (const slug of ['corn', 'xrpman', 'xmeme', 'rlusd']) {
    const bytes = fs.readFileSync(path.join(SEEDS, slug, 'manifest.json'));
    const digest = nodeCrypto.createHash('sha256').update(bytes).digest('hex');
    assert.equal(c.Seed.MANIFEST_SHA256[slug], digest, slug + ' pin is current');
  }
});

test('manifest tampering: a self-consistent but altered manifest is rejected by the pinned digest', async () => {
  const c = seedCtx({ tamper: (url) => url.includes('manifest.json') });
  await assert.rejects(() => c.Seed.maybeSeedBank(CORN_POOL, 'CORN', 'ammhist_' + CORN_POOL), /manifest SHA-256 mismatch/);
  assert.equal(c.fetches.filter(u => u.includes('chunk-')).length, 0, 'no payload is fetched off an unauthenticated manifest');
  assert.equal(c.store['ammhist_' + CORN_POOL], undefined);
});

test('adoption race: a bank appearing during the seed fetch is adopted, never overwritten', async () => {
  const rival = { data: [{ hash: 'X', ts: 1790000000000, priceXRP: 1, amountXRP: 1, amountTok: 1, side: 'buy', maker: 'rRival' }], ts: 1790000000000, state: 'interrupted', bankCur: 'CORN', covCreateHash: 'RIVAL' };
  const c = seedCtx({ fetchHook: (url, store) => { if (url.includes('chunk-')) store['ammhist_' + CORN_POOL] = rival; } });
  const rec = await c.Seed.maybeSeedBank(CORN_POOL, 'CORN', 'ammhist_' + CORN_POOL);
  assert.equal(rec, rival, 'the appeared bank is returned for adoption');
  assert.equal(c.store['ammhist_' + CORN_POOL], rival, 'the seed did not overwrite it');
});

test('quota failure: a silently dropped write adopts nothing (no in-session “complete”)', async () => {
  const c = seedCtx({ lsSet: () => {} });   // the write never lands — the old swallow-all behavior
  const rec = await c.Seed.maybeSeedBank(CORN_POOL, 'CORN', 'ammhist_' + CORN_POOL);
  assert.equal(rec, null);
});

test('read-back mismatch: our own short/corrupted write adopts nothing', async () => {
  const c = seedCtx({ lsSet: (k, v, store) => { store[k] = Object.assign({}, v, { data: v.data.slice(0, 100) }); } });   // same creation hash, truncated series
  const rec = await c.Seed.maybeSeedBank(CORN_POOL, 'CORN', 'ammhist_' + CORN_POOL);
  assert.equal(rec, null);
});

test('read-back fingerprint: a mid-series corruption preserving count, creation hash and tail ts adopts nothing (DOT ticket)', async () => {
  const c = seedCtx({ lsSet: (k, v, store) => { const d = v.data.slice(); const i = Math.floor(d.length / 2); d[i] = Object.assign({}, d[i], { priceXRP: d[i].priceXRP * 2 }); store[k] = Object.assign({}, v, { data: d }); } });   // every cheap check passes — only the full-record SHA-256 can catch this
  const rec = await c.Seed.maybeSeedBank(CORN_POOL, 'CORN', 'ammhist_' + CORN_POOL);
  assert.equal(rec, null);
  assert.ok(c.logs.warn.some(m => /persist verification failed/.test(m)));
});

test('concurrent winner: a different bank landing in our write window is adopted, not clobbered', async () => {
  const winner = { data: [{ hash: 'Y', ts: 1790000000000, priceXRP: 2, amountXRP: 2, amountTok: 2, side: 'sell', maker: 'rWinner' }], ts: 1790000000000, state: 'complete', bankCur: 'CORN', covCreate: true, covCreateHash: 'WINNER', covCreateLedger: 5, covCreateValidated: true, covOldestTx: 1790000000000, verified: 3 };
  const c = seedCtx({ lsSet: (k, v, store) => { store[k] = winner; } });
  const rec = await c.Seed.maybeSeedBank(CORN_POOL, 'CORN', 'ammhist_' + CORN_POOL);
  assert.equal(rec, winner);
  assert.equal(c.store['ammhist_' + CORN_POOL], winner);
});

test('decoder bounds: malformed packed data throws — never a partial decode', async () => {
  const c = seedCtx();
  const man = { sides: ['buy', 'sell'], types: ['OfferCreate'] };
  const enc = (records) => {
    const table = Buffer.from(JSON.stringify(['rMaker1']));
    const len = Buffer.alloc(4); len.writeUInt32LE(table.length, 0);
    return Buffer.concat([len, table, ...records]);
  };
  const vi = (n) => { const o = []; let v = n; do { let b = v % 128; v = Math.floor(v / 128); if (v) b |= 0x80; o.push(b); } while (v); return Buffer.from(o); };
  const f64s = (a, b, cc) => { const x = Buffer.alloc(24); x.writeDoubleLE(a, 0); x.writeDoubleLE(b, 8); x.writeDoubleLE(cc, 16); return x; };
  const good = enc([Buffer.concat([vi(1000), vi(0), Buffer.from([0, 0]), f64s(1.5, 10, 15)])]);
  const out = c.Seed.decodeChunk(new Uint8Array(good), man);
  assert.equal(out.length, 1); assert.equal(out[0].ts, 1000); assert.equal(out[0].priceXRP, 1.5); assert.equal(out[0].maker, 'rMaker1');
  const bad = {
    'truncated record': enc([Buffer.concat([vi(1000), vi(0), Buffer.from([0, 0]), f64s(1.5, 10, 15).subarray(0, 10)])]),
    'runaway varint': enc([Buffer.from([0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80])]),
    'maker index out of range': enc([Buffer.concat([vi(1000), vi(9), Buffer.from([0, 0]), f64s(1.5, 10, 15)])]),
    'side index out of range': enc([Buffer.concat([vi(1000), vi(0), Buffer.from([7, 0]), f64s(1.5, 10, 15)])]),
    'non-finite price': enc([Buffer.concat([vi(1000), vi(0), Buffer.from([0, 0]), f64s(NaN, 10, 15)])]),
    'maker table overruns buffer': Buffer.concat([Buffer.from([0xff, 0xff, 0xff, 0x7f]), Buffer.from('[]')]),
    'unsafe-integer delta (2^53)': enc([Buffer.concat([vi(9007199254740992), vi(0), Buffer.from([0, 0]), f64s(1.5, 10, 15)])]),
    'accumulated ts overflow (2^52 + 2^52)': enc([Buffer.concat([vi(4503599627370496), vi(0), Buffer.from([0, 0]), f64s(1.5, 10, 15)]), Buffer.concat([vi(4503599627370496), vi(0), Buffer.from([0, 0]), f64s(1.5, 10, 15)])]),
  };
  for (const [name, buf] of Object.entries(bad)) assert.throws(() => c.Seed.decodeChunk(new Uint8Array(buf), man), /seed decode/, name);
});

test('adoption validation: a foreign bank (wrong bankCur) is never promoted — bytes preserved, seed returns null', async () => {
  const foreign = { data: [{ hash: 'F', ts: 1790000000000, priceXRP: 1, amountXRP: 1, amountTok: 1, side: 'buy', maker: 'rForeign' }], ts: 1790000000000, state: 'complete', bankCur: 'OTHER', covCreate: true, covCreateHash: 'FOREIGN', covCreateLedger: 5, covCreateValidated: true, covOldestTx: 1790000000000, verified: 3 };
  const c = seedCtx({ fetchHook: (url, store) => { if (url.includes('chunk-')) store['ammhist_' + CORN_POOL] = foreign; } });
  const rec = await c.Seed.maybeSeedBank(CORN_POOL, 'CORN', 'ammhist_' + CORN_POOL);
  assert.equal(rec, null, 'a foreign record is not adopted even with a full proof shape');
  assert.equal(c.store['ammhist_' + CORN_POOL], foreign, 'its bytes are preserved untouched for the scan’s own state machine');
});

test('adoption validation: an unproven “complete” bank is never promoted', async () => {
  const unproven = { data: [{ hash: 'U', ts: 1790000000000, priceXRP: 1, amountXRP: 1, amountTok: 1, side: 'buy', maker: 'rUnproven' }], ts: 1790000000000, state: 'complete', bankCur: 'CORN', covCreateHash: 'NOPROOF' };
  const c = seedCtx({ fetchHook: (url, store) => { if (url.includes('chunk-')) store['ammhist_' + CORN_POOL] = unproven; } });
  const rec = await c.Seed.maybeSeedBank(CORN_POOL, 'CORN', 'ammhist_' + CORN_POOL);
  assert.equal(rec, null);
  assert.equal(c.store['ammhist_' + CORN_POOL], unproven, 'bytes preserved for re-proof by a real scan');
});

test('XMEME candles tier is state-silent: no bank, no storage writes at all', async () => {
  const c = seedCtx();
  const rows = await c.Seed.candles(XMEME_POOL, '24h');
  assert.ok(rows && rows.length > 900);
  assert.deepEqual(Object.keys(c.store), [], 'seed candles never touch storage — chart coverage is not history completeness');
});

test('RLUSD candles tier: 607k-trade pool refuses the bank tier and serves seeded candles, state-silent', async () => {
  const c = seedCtx();
  const bank = await c.Seed.maybeSeedBank(RLUSD_POOL, 'RLUSD', 'ammhist_' + RLUSD_POOL);
  assert.equal(bank, null, 'above the bank budget — no bank is seeded');
  assert.deepEqual(Object.keys(c.store), [], 'the refused bank tier wrote nothing');
  const rows = await c.Seed.candles(RLUSD_POOL, '24h');
  assert.ok(rows && rows.length > 400, 'daily candles resample from the 13,424 seeded hourly rows');
  assert.deepEqual(Object.keys(c.store), [], 'candles tier never touches storage');
});

// Adapter-level: cachedOnly must stay network-silent, and the seed hook serves the PINNED
// account even if the live token selection moved mid-flight.
function adapterCtx() {
  const c = seedCtx();
  let curTok = { issuer: 'rBTjqSwQnbjCgFtHSjzDHRVArTdrmxpesK', currency: 'CORN' };
  const start = source.indexOf('async loadChartCandlesFromTxHistory');
  const endMark = '\n  },\n  computeRSI14';
  const end = source.indexOf(endMark, start);
  assert.ok(start > 0 && end > start, 'adapter method slice found');
  const method = source.slice(start, end + 4);   // through the method's closing brace (the ',' stays behind)
  vm.runInContext(
    'Data = { freshenFront: async (a, h) => h, ammTrades: async () => globalThis.__stubTrades || [], accountTrades: async () => [] };' +
    'TK = () => globalThis.__curTok; curCode = (x) => x;' +
    'Adapters = { buildOHLCVFromTrades: (trades) => [], ' + method + ' };' +
    'globalThis.Adapters = Adapters;',
    c);
  c.setTok = (t) => { c.__curTok = t; };
  c.setTok(curTok);
  return c;
}

test('adapter cachedOnly: returns empty and stays network-silent (seed never consulted)', async () => {
  const c = adapterCtx();
  const out = await c.Adapters.loadChartCandlesFromTxHistory('24h', { account: CORN_POOL, token: { issuer: 'rBTjqSwQnbjCgFtHSjzDHRVArTdrmxpesK', currency: 'CORN' }, cachedOnly: true });
  assert.ok(Array.isArray(out) && out.length === 0, 'empty result (cross-realm array — no deepEqual)');
  assert.equal(c.fetches.length, 0, 'cachedOnly issued no fetches');
});

test('adapter span-bail: seed candles serve the pinned account after a mid-flight token switch', async () => {
  const c = adapterCtx();
  const t0 = 1767225600000;   // 2026-01-01
  c.__stubTrades = [
    { hash: 'a', ts: t0, priceXRP: 1, amountXRP: 1, amountTok: 1, side: 'buy', maker: 'rM' },
    { hash: 'b', ts: t0 + 3600000, priceXRP: 1, amountXRP: 1, amountTok: 1, side: 'buy', maker: 'rM' },
  ];
  c.setTok({ issuer: 'rSomeoneElse', currency: 'OTHER' });   // the user switched tokens mid-flight
  const out = await c.Adapters.loadChartCandlesFromTxHistory('24h', { account: CORN_POOL, token: { issuer: 'rBTjqSwQnbjCgFtHSjzDHRVArTdrmxpesK', currency: 'CORN' } });
  const doc = JSON.parse(fs.readFileSync(path.join(SEEDS, 'corn', 'candles.json'), 'utf8'));
  const expectDays = new Set(doc.candles.map(x => Math.floor(x[0] / 86400000))).size;
  assert.equal(out.length, expectDays, 'the pinned pool’s seeded daily candles came back');
  assert.equal(out[0].time, Math.floor(doc.candles[0][0] / 86400000) * 86400);
});
