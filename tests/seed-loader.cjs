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
    lsSet: (k, v) => { store[k] = v; },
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
