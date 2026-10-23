// XMEME checkpoint-durability hotfix (DOT ticket) — verified bank writes.
// The field failure: a session reported 9,499 banked XMEME swaps, the app restarted, and
// the scan resumed from 2,210 — later checkpoint writes had silently never landed, and no
// log line said so (lsSet swallows every error). These tests pin the new contract:
// writes are serialized once, classified on exception (quota / security), READ BACK and
// validated before they count as saved; a position-dominated write is refused as
// checkpoint_superseded so a late checkpoint can never rewind a bank; failures leave the
// durable record and the in-memory scan untouched. Read-only VM-slice tests.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const assert = require('node:assert/strict'), { test } = require('node:test');
const source = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'index.html'), 'utf8');

function makeStorage() {
  const map = new Map();
  return {
    map, mode: 'normal',
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) {
      if (this.mode === 'quota') { const e = new Error('exceeded'); e.name = 'QuotaExceededError'; e.code = 22; throw e; }
      if (this.mode === 'security') { const e = new Error('denied'); e.name = 'SecurityError'; e.code = 18; throw e; }
      if (this.mode === 'truncate') { map.set(k, String(v).slice(0, Math.floor(String(v).length / 2))); return; }
      if (this.mode === 'swap') { map.set(k, JSON.stringify({ data: [], state: 'interrupted', marker: null, bankCur: 'ZZZ' })); return; }
      map.set(k, String(v));
    },
    removeItem(k) { map.delete(k); },
  };
}

function bankCtx(storage) {
  const dbg = [];
  const c = vm.createContext({
    Map, Set, Promise, Date, Math, Number, JSON, Error, Object,
    localStorage: storage, VKEY: 'test',
    now: () => 1791239000000,
    TK: () => ({ issuer: 'rISSUER', currency: 'TOK' }),
    curCode: (x) => x, curCanon: (x) => x, curDisplay: (x) => x,
    DBG: { info: (m) => dbg.push(m), warn: (m) => dbg.push(m), error: (m) => dbg.push(m) },
    CONFIG: {}, xrpltoKey: () => '', xrpltoAuth: (u) => ({ url: u, headers: {} }),
    fetch: async () => { throw new Error('unused'); },
  });
  const gStart = source.indexOf('function lsGet');
  const gEnd = source.indexOf('\n}', source.indexOf('function lsSetVerified')) + 2;
  assert.ok(gStart > 0 && gEnd > gStart, 'storage helpers slice found (lsGet/lsSet/lsSetVerified)');
  vm.runInContext(source.slice(gStart, gEnd), c);
  const pStart = source.indexOf('/* PROOF-PREDICATE:BEGIN');
  const pEnd = source.indexOf('/* PROOF-PREDICATE:END */');
  vm.runInContext(source.slice(pStart, pEnd + '/* PROOF-PREDICATE:END */'.length), c);
  const start = source.indexOf('const Data = {');
  const end = source.indexOf('const App = {');
  vm.runInContext(source.slice(start, end) + '\nglobalThis.Data = Data;', c);
  return { c, dbg };
}

const T0 = 1737504000000; // 2025-01-21
const mkTrades = (n, oldest, step = 86400000) => Array.from({ length: n }, (_, i) => ({ ts: oldest + i * step, hash: 'H' + i, maker: 'rM', side: 'buy', priceXRP: 1, amountTok: 1, amountXRP: 1 }));
const rec = (trades, state, marker) => ({ data: trades, ts: 1791239000000, state, marker, pages: 4, covOldestTx: trades.length ? trades[0].ts : null, covCreate: false, covCreateHash: null, covCreateLedger: null, covCreateValidated: false, bankCur: 'TOK' });
const ACCT = 'rPOOLACCOUNT';

test('verified write + controlled reload: the record read back is the record restored after a fresh boot', () => {
  const storage = makeStorage();
  const { c, dbg } = bankCtx(storage);
  const res = c.Data._ammBankWrite(ACCT, rec(mkTrades(10, T0), 'interrupted', 'M1'), 'checkpoint');
  assert.equal(res.ok, true);
  assert.ok(res.bytes > 0, 'payload size is measured');
  assert.ok(dbg.some(m => m.includes('AMM bank write [checkpoint]') && m.includes('bytes=') && m.includes('swaps=10') && m.includes('marker=present') && m.includes('verified')), 'telemetry carries op, bytes, count, marker, outcome');
  const again = bankCtx(storage);                       // a fresh context = a reloaded app, same storage
  const back = again.c.lsGet('ammhist_' + ACCT, null);
  assert.equal(back.data.length, 10);
  assert.equal(back.marker, 'M1');
  assert.equal(back.state, 'interrupted');
});

test('quota exception: classified write_exception:quota, the durable checkpoint is untouched', () => {
  const storage = makeStorage();
  const { c } = bankCtx(storage);
  assert.equal(c.Data._ammBankWrite(ACCT, rec(mkTrades(10, T0), 'interrupted', 'M1'), 'checkpoint').ok, true);
  storage.mode = 'quota';
  const res = c.Data._ammBankWrite(ACCT, rec(mkTrades(20, T0 - 86400000), 'interrupted', 'M2'), 'checkpoint');
  assert.deepEqual([res.ok, res.failure, res.detail], [false, 'write_exception', 'quota']);
  const back = c.lsGet('ammhist_' + ACCT, null);
  assert.equal(back.data.length, 10, 'the earlier verified checkpoint still stands');
  assert.equal(back.marker, 'M1', 'and its resume marker is the one a restart would use');
});

test('security exception: classified write_exception:security', () => {
  const storage = makeStorage();
  const { c } = bankCtx(storage);
  storage.mode = 'security';
  const res = c.Data._ammBankWrite(ACCT, rec(mkTrades(5, T0), 'interrupted', 'M1'), 'checkpoint');
  assert.deepEqual([res.ok, res.failure, res.detail], [false, 'write_exception', 'security']);
});

test('silent corruption: a truncated or substituted stored record is a readback_mismatch, never a save', () => {
  const storage = makeStorage();
  const { c } = bankCtx(storage);
  storage.mode = 'truncate';
  let res = c.Data._ammBankWrite(ACCT, rec(mkTrades(10, T0), 'interrupted', 'M1'), 'checkpoint');
  assert.equal(res.failure, 'readback_mismatch');
  storage.mode = 'swap';
  res = c.Data._ammBankWrite(ACCT, rec(mkTrades(10, T0), 'interrupted', 'M1'), 'checkpoint');
  assert.equal(res.failure, 'readback_mismatch', 'a parseable but wrong record fails validation too');
});

test('superseded: an interrupted write can never rewind a COMPLETE bank (XRPMAN history stays exactly as banked)', () => {
  const storage = makeStorage();
  const { c } = bankCtx(storage);
  const full = rec(mkTrades(100, T0), 'complete', null);
  full.verified = 3; full.covCreate = true; full.covCreateHash = 'H'; full.covCreateLedger = 1; full.covCreateValidated = true;
  assert.equal(c.Data._ammBankWrite(ACCT, full, 'complete').ok, true);
  const res = c.Data._ammBankWrite(ACCT, rec(mkTrades(50, T0 + 30 * 86400000), 'interrupted', 'M9'), 'checkpoint');
  assert.equal(res.failure, 'checkpoint_superseded');
  const back = c.lsGet('ammhist_' + ACCT, null);
  assert.equal(back.state, 'complete');
  assert.equal(back.data.length, 100);
  assert.equal(back.verified, 3, 'the proof stamp survives untouched');
});

test('superseded: a late, shallower checkpoint cannot overwrite a deeper durable one (the field failure shape)', () => {
  const storage = makeStorage();
  const { c } = bankCtx(storage);
  assert.equal(c.Data._ammBankWrite(ACCT, rec(mkTrades(80, T0), 'interrupted', 'M-DEEP'), 'checkpoint').ok, true);
  const res = c.Data._ammBankWrite(ACCT, rec(mkTrades(30, T0 + 40 * 86400000), 'interrupted', 'M-STALE'), 'checkpoint');
  assert.equal(res.failure, 'checkpoint_superseded');
  assert.equal(c.lsGet('ammhist_' + ACCT, null).marker, 'M-DEEP', 'the deeper position still owns the bank');
});

test('legitimate progress is never blocked: deeper checkpoints and front-freshens write through', () => {
  const storage = makeStorage();
  const { c } = bankCtx(storage);
  assert.equal(c.Data._ammBankWrite(ACCT, rec(mkTrades(50, T0 + 10 * 86400000), 'interrupted', 'M1'), 'checkpoint').ok, true);
  assert.equal(c.Data._ammBankWrite(ACCT, rec(mkTrades(80, T0), 'interrupted', 'M2'), 'checkpoint').ok, true, 'a deeper walk position writes');
  const fresh = rec(mkTrades(81, T0), 'interrupted', 'M2');
  assert.equal(c.Data._ammBankWrite(ACCT, fresh, 'freshen').ok, true, 'a front-freshen (newer newest trade) writes');
  assert.equal(c.Data._ammBankWrite(ACCT, rec([], 'interrupted', 'M3'), 'checkpoint').ok, false, 'but an empty write over a non-empty bank is refused');
});

test('identical-position restatement is NOT domination: a failed re-scan may re-state its own bank as interrupted (round 4)', () => {
  const storage = makeStorage();
  const { c } = bankCtx(storage);
  const full = rec(mkTrades(100, T0), 'complete', null);
  assert.equal(c.Data._ammBankWrite(ACCT, full, 'complete').ok, true);
  const res = c.Data._ammBankWrite(ACCT, rec(mkTrades(100, T0), 'interrupted', null), 'persist');
  assert.equal(res.ok, true, 'the same span and count, re-stated — the write goes through');
  assert.equal(c.lsGet('ammhist_' + ACCT, null).state, 'interrupted', 'so the next call re-verifies instead of serving the stale complete');
});

test('serialization failure: a circular record is classified, not thrown', () => {
  const storage = makeStorage();
  const { c } = bankCtx(storage);
  const bad = rec(mkTrades(3, T0), 'interrupted', 'M1');
  bad.data[0].self = bad.data[0];
  const res = c.Data._ammBankWrite(ACCT, bad, 'checkpoint');
  assert.equal(res.failure, 'serialization_failure');
});

test('incomparable markers: a front-grown restart candidate writes with its own cursor — union data intact, state honest, no proof claimed', () => {
  // DOT audit point: the position guard does not compare marker strings, so what happens
  // when a candidate is NOT dominated (its span grew at the front via union with the
  // preserved bank) but its own walk cursor is shallower than the durable record's?
  // Pinned behavior: the write goes through carrying the candidate's OWN cursor — a
  // record's data and marker are inseparable (one serialization, read-back validates
  // marker presence). The banked cursor can therefore regress in this one shape; the
  // safety basis is NOT marker monotonicity. It is: (1) union persistence — the
  // candidate's data still contains every durable trade, nothing is lost; (2) the
  // record's state stays 'interrupted' and it carries no creation proof, so no reader
  // can serve it as complete; (3) a resume from the shallower cursor re-walks
  // [cursor -> creation] and re-unions by hash — the cost of a regressed cursor is
  // re-walking, never skipped coverage, because a walk ends complete only when the
  // record's own evidence chain satisfies proofProven.
  const storage = makeStorage();
  const { c } = bankCtx(storage);
  assert.equal(typeof c.proofProven, 'function', 'the shared proof predicate is in scope');
  assert.equal(c.Data._ammBankWrite(ACCT, rec(mkTrades(80, T0), 'interrupted', 'M-DEEP'), 'checkpoint').ok, true);
  const candidate = rec(mkTrades(85, T0), 'interrupted', 'M-SHALLOW');   // same inherited deep span, front +5 newer trades, own cursor shallower
  const res = c.Data._ammBankWrite(ACCT, candidate, 'checkpoint');
  assert.equal(res.ok, true, 'not dominated (newer newest trade) — the write is legitimate progress, not a rewind');
  const back = c.lsGet('ammhist_' + ACCT, null);
  assert.equal(back.data.length, 85, 'union data intact — every durable trade survives');
  assert.equal(back.data[0].ts, T0, 'the deep end of the span survives');
  assert.equal(back.marker, 'M-SHALLOW', 'the record carries its own walk\'s cursor — data and marker never mix across walks');
  assert.equal(back.state, 'interrupted', 'never dressed as complete');
  assert.equal(c.proofProven(back), false, 'no creation evidence in the record — no reader can serve it as proven history');
});

test('failed completion: a quota-failed complete+verified candidate never reaches the durable record', () => {
  // DOT audit item: confirmation that failed persistence never reports a completed
  // durable bank. At the write layer: the completion candidate (state 'complete',
  // verified stamp, creation proof) is refused by the storage failure, and the
  // durable record keeps its last verified state — interrupted, stamp-free. The
  // completion call site additionally logs 'completion NOT durably banked' whenever
  // this write returns not-ok, so the failure is on the DBG record, never silent.
  const storage = makeStorage();
  const { c } = bankCtx(storage);
  assert.equal(c.Data._ammBankWrite(ACCT, rec(mkTrades(60, T0), 'interrupted', 'M1'), 'checkpoint').ok, true);
  const full = rec(mkTrades(100, T0 - 20 * 86400000), 'complete', null);
  full.verified = 3; full.covCreate = true; full.covCreateHash = 'H'; full.covCreateLedger = 1; full.covCreateValidated = true; full.covOldestTrade = full.data[0].ts;
  assert.equal(c.proofProven(full), true, 'the candidate itself satisfies the proof predicate — only the write can stop it');
  storage.mode = 'quota';
  const res = c.Data._ammBankWrite(ACCT, full, 'complete');
  assert.deepEqual([res.ok, res.failure, res.detail], [false, 'write_exception', 'quota']);
  const back = c.lsGet('ammhist_' + ACCT, null);
  assert.equal(back.state, 'interrupted', 'the durable bank does NOT wear the completion');
  assert.equal(back.marker, 'M1', 'the resume cursor is the last verified one');
  assert.equal(back.data.length, 60, 'the durable trades are the last verified set');
  assert.equal(back.verified, undefined, 'the proof stamp never landed');
});
