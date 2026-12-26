// WalletScan fast paint (2026-12-25 phone log) — the scan's dossier used to block on
// Promise.all(Data.account, _activatedBy /* forward account_tx */, _history) before painting
// anything, all serialized on the governor's single account_tx lane (a logged issuer fetch
// took 28,162ms while the scan sat on a spinner). These tests pin the new contract:
//   1. The dossier paints from the account snapshot ALONE, while activation/history are
//      still in flight; they fill their sections in when they land.
//   2. A superseded scan's background extras never paint into the newer scan.
//   3. Data.accountCached(addr) reuses a fresh trustline snapshot instead of
//      re-fetching the page; Data.account(addr) always fetches live.
// Read-only VM-slice tests — never signs or submits.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const assert = require('node:assert/strict'), { test } = require('node:test');
const source = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'index.html'), 'utf8');
const flush = () => new Promise(setImmediate);
const ADDR = 'rSCANtarget1111111111111111111111';
const FUNDER = 'rFUNDER11111111111111111111111111';

// ── WalletScan slice ─────────────────────────────────────────────────────────
function scanCtx() {
  const els = {};
  const el = id => els[id] || (els[id] = { innerHTML: '', textContent: '', value: '', style: {}, classList: { toggle() {}, add() {}, remove() {} } });
  const calls = { mounts: 0, activity: 0, nfts: 0 };
  let releaseExtras;
  const extrasGate = new Promise(r => { releaseExtras = r; });
  const c = vm.createContext({
    Map, Set, Promise, Date, Math, Number, JSON, Error, Object,
    $: el,
    t: x => x, I18N: { t: x => x },
    short: a => String(a).slice(0, 5) + '…' + String(a).slice(-4),
    fmt: (v, n) => Number(v).toFixed(n == null ? 2 : n),
    curDisplay: x => x, isLPCurrency: () => false,
    lsGet: (k, d) => d, lsSet() {},
    toast() {}, Confirm: { close() {} },
    DBG: { info() {}, warn() {}, error() {} },
    Chart: { _xrpUsd: 2 },
    Registry: { iconHtml: () => '' },
    NFT: { _iconSvg: () => '', _thumbImg: () => '', saveCache() {}, loadCache() {} },
    Data: { account: async () => ({ info: { Balance: '2500000', OwnerCount: 3 }, lines: [], unfunded: false }) },
    XRPL: { req: async () => ({ result: { transactions: [] } }) },
    document: { hidden: false, createElement: () => ({ style: {} }), head: { appendChild() {} }, addEventListener() {} },
    setTimeout: () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {},
    IntersectionObserver: undefined,
  });
  const start = source.indexOf('const WalletScan = {');
  const end = source.indexOf('\n};', start) + 3;
  assert.ok(start > 0 && end > start, 'WalletScan slice found');
  vm.runInContext(source.slice(start, end) + '\nglobalThis.WalletScan = WalletScan;', c);
  const WS = c.WalletScan;
  WS._loadActivity = async () => { calls.activity++; };
  WS._loadNfts = async () => { calls.nfts++; };
  WS._mountGraph = async () => { calls.mounts++; };
  WS._activatedBy = async () => { await extrasGate; return { by: FUNDER, ts: 1700000000000 }; };
  WS._history = async () => { await extrasGate; return { events: [], peers: [{ addr: FUNDER, n: 3 }] }; };
  return { c, WS, els, el, calls, releaseExtras: () => releaseExtras() };
}

test('dossier paints from the account snapshot alone — history still in flight', async () => {
  const { WS, el, calls, releaseExtras } = scanCtx();
  await WS.scan(ADDR);   // resolves WITHOUT waiting for the gated extras
  const body = el('wsBody').innerHTML;
  assert.match(body, /XRP Balance/, 'dossier painted');
  assert.match(el('wsGraphHost').innerHTML, /Loading connections/, 'graph waits for background history');
  assert.equal(el('wsActiv').innerHTML, '', 'activation row not filled yet');
  assert.equal(calls.mounts, 0, 'graph not mounted before peers arrive');
  assert.equal(WS.data.extrasLoaded, false);
  releaseExtras(); await flush(); await flush();
  assert.equal(WS.data.extrasLoaded, true);
  assert.match(el('wsActiv').innerHTML, /Activated by/, 'activation filled in when it landed');
  assert.equal(calls.mounts, 1, 'graph mounted once extras landed');
});

test('superseded scan: late extras from the old scan never paint', async () => {
  const { WS, el, calls, releaseExtras } = scanCtx();
  await WS.scan(ADDR);
  WS.cur = 'rOTHERwallet222222222222222222222';   // user moved to a newer scan
  WS.data = { addr: WS.cur, acct: null, activ: null, txs: { events: [], peers: [] }, nfts: null, extrasLoaded: false };
  releaseExtras(); await flush(); await flush();
  assert.equal(calls.mounts, 0, 'old scan extras did not mount a graph');
  assert.equal(el('wsActiv').innerHTML, '', 'old scan extras did not fill the activation row');
});

// ── Data.accountCached slice ───────────────────────────────────────────
function dataCtx() {
  let time = 1798242000000;
  const calls = [];
  const c = vm.createContext({
    Map, Set, Promise, Date, Math, Number, JSON, Error,
    now: () => time,
    short: a => String(a).slice(0, 8),
    DBG: { info() {}, warn() {}, error() {} },
    XRPL: { req: async (q) => {
      calls.push(q.command);
      if (q.command === 'account_info') return { result: { account_data: { Balance: '1000000', OwnerCount: 0 } } };
      if (q.command === 'account_lines') return { result: { lines: [{ account: 'rISS', currency: 'TOK', balance: '5' }], ledger_hash: 'H', validated: true } };
      throw new Error('unexpected ' + q.command);
    } },
  });
  const method = (start, end) => {
    const a = source.indexOf(start), b = source.indexOf(end, a);
    assert.ok(a >= 0 && b > a, start);
    return vm.runInContext('({' + source.slice(a, b) + '})', c);
  };
  c.Data = Object.assign({}, method('  // One bounded, paginated trustline snapshot per wallet.', '  async accountTrades('));
  return { c, calls, advance: ms => { time += ms; } };
}

test('accountCached reuses a fresh snapshot; account() always fetches live', async () => {
  const { c, calls } = dataCtx();
  const a1 = await c.Data.accountCached(ADDR);
  assert.equal(a1.lines.length, 1);
  assert.equal(calls.filter(x => x === 'account_lines').length, 1, 'first scan fetched the page');
  const a2 = await c.Data.accountCached(ADDR);
  assert.equal(a2.lines.length, 1, 'snapshot lines served');
  assert.equal(calls.filter(x => x === 'account_lines').length, 1, 'second scan did NOT re-fetch trustlines');
  const a3 = await c.Data.account(ADDR);   // no opt-in — balance-critical caller
  assert.equal(a3.lines.length, 1);
  assert.equal(calls.filter(x => x === 'account_lines').length, 2, 'default path still fetches live');
});

test('accountCached snapshot expires after 30s', async () => {
  const { c, calls, advance } = dataCtx();
  await c.Data.accountCached(ADDR);
  advance(31000);
  await c.Data.accountCached(ADDR);
  assert.equal(calls.filter(x => x === 'account_lines').length, 2, 'stale snapshot re-fetched');
});
