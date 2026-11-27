// Orders/Tx follow-up (DOT ticket) — tab persistence.
// Switching sub-tabs used to wipe the list to a spinner and re-fetch from zero. These tests
// pin the new contract: stale-while-revalidate cache per sub-tab, late results land in
// their own cache without painting over the live selection, All Trades + Traders share ONE
// issuer account_tx flight, refresh failures keep the saved rows, and wallet-scoped tabs
// never leak across wallets. Read-only VM-slice tests — never signs or submits.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const assert = require('node:assert/strict'), { test } = require('node:test');
const source = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'index.html'), 'utf8');
const flush = () => new Promise(setImmediate);

const TRADES = [
  { maker: 'rMAKER1', side: 'buy', priceXRP: 0.5, amountTok: 10, amountXRP: 5, ts: Date.now() - 60000 },
  { maker: 'rMAKER2', side: 'sell', priceXRP: 0.25, amountTok: 8, amountXRP: 2, ts: Date.now() - 120000 },
];

function txCtx(opts = {}) {
  const el = { innerHTML: '', _host: { innerHTML: '' }, querySelector() { return this._host; } };
  const dbg = [];
  const state = {
    issuerCalls: 0, accountCalls: 0, linesCalls: 0, limitCalls: 0,
    issuerImpl: opts.issuerImpl || (async () => ({ trades: TRADES, shared: false })),
    linesImpl: opts.linesImpl || (async () => ({ result: { lines: [{ currency: 'TOK', account: 'rHOLDER1', balance: '-42' }] } })),
  };
  const c = vm.createContext({
    Map, Set, Promise, Date, Math, Number, JSON, Error, Object,
    $: (id) => (id === 'txList' ? el : null),
    document: { querySelectorAll: () => [], hidden: false },
    window: { t: (s) => s },
    t: (s) => s,
    now: () => Date.now(),
    fmt: (v) => String(v), short: (a) => String(a).slice(0, 8) + '…',
    TK: () => ({ issuer: 'rISSUER', currency: 'TOK' }),
    curCode: (x) => x,
    Wallet: { addr: opts.addr === undefined ? 'rWALLET_A' : opts.addr },
    WalletScan: { open() {} },
    App: { tab: 'tx' },
    DBG: { info: (m) => dbg.push(m), warn: (m) => dbg.push(m), error: (m) => dbg.push(m) },
    Data: {
      issuerTrades: async () => { state.issuerCalls++; return state.issuerImpl(); },
      accountTrades: async () => { state.accountCalls++; return TRADES; },
    },
    XRPL: { req: async (q) => { if (q.command === 'account_lines') { state.linesCalls++; return state.linesImpl(); } throw new Error('unexpected req'); } },
    LimitUI: { _openTotal: 2, loadOpen: async (host) => { state.limitCalls++; if (host) host.innerHTML = '<div class="lim-oo">ORDERS</div>'; } },
  });
  const start = source.indexOf('const Tx = {');
  const end = source.indexOf('\n};', start) + 3;
  assert.ok(start > 0 && end > start, 'Tx slice found');
  vm.runInContext(source.slice(start, end) + '\nglobalThis.Tx = Tx;', c);
  return { c, el, state, dbg };
}

test('tab round-trip: each tab loads once; revisits paint from cache with NO new fetch (the shared flight itself is proven at the Data layer below)', async () => {
  const { c, el, state } = txCtx();
  c.Tx.sub = 'all'; await c.Tx.render();
  assert.equal(state.issuerCalls, 1);
  assert.ok(el.innerHTML.includes('txrow'), 'all trades painted');
  c.Tx.sub = 'traders'; await c.Tx.render(); await flush();
  assert.ok(el.innerHTML.includes('rMAKER1'), 'traders painted');
  c.Tx.sub = 'all';
  const p = c.Tx.render();
  assert.ok(el.innerHTML.includes('txrow'), 'returning to All paints INSTANTLY from cache (before any await settles)');
  await p;
  assert.equal(state.issuerCalls, 2, 'one load per tab, then cache — no refetch on revisit');
});

test('late result: a slow All Trades load cannot paint over Traders — it lands in its own cache', async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const { c, el, state } = txCtx({ issuerImpl: async () => { await gate; return { trades: TRADES, shared: false }; } });
  c.Tx.sub = 'all'; const pAll = c.Tx.render();          // hangs on the gate
  c.Tx.sub = 'traders';                                    // user moves on — traders shares the same (hanging) flight in the real app;
  state.issuerImpl = async () => ({ trades: TRADES, shared: true });   // model the second tab's own paint path via holders instead:
  c.Tx.sub = 'holders'; await c.Tx.render();
  assert.ok(el.innerHTML.includes('rHOLDER1'), 'holders painted while all was still loading');
  release(); await pAll; await flush();
  assert.ok(el.innerHTML.includes('rHOLDER1'), 'the late All result did NOT overwrite the live Holders paint');
  c.Tx.sub = 'all'; await c.Tx.render();
  assert.ok(el.innerHTML.includes('txrow'), 'the late result was cached — All now paints without drama');
});

test('F5: overlapping renders of the SAME sub-tab — the slower first load still paints on key match', async () => {
  let releaseFirst;
  const gateFirst = new Promise(r => { releaseFirst = r; });
  let call = 0;
  const { c, el, dbg } = txCtx({ issuerImpl: async () => { call++; if (call === 1) await gateFirst; return { trades: TRADES, shared: false }; } });
  c.Tx.sub = 'all'; const p1 = c.Tx.render();              // first render hangs on the gate
  const p2 = c.Tx.render();                                // same sub-tab re-render (bumps _gen under the old guard)
  await p2;
  assert.ok(el.innerHTML.includes('txrow'), 'second render painted');
  el.innerHTML = 'CLEARED';
  releaseFirst(); await p1; await flush();
  assert.ok(el.innerHTML.includes('txrow'), 'the late first load PAINTED — selection key never moved (F5)');
  assert.ok(dbg.some(m => /Tx all: painted 2 rows/.test(m)), 'paint is logged');
  assert.ok(!dbg.some(m => /Tx all: late result cached, not painted/.test(m)), 'no false "selection moved" for a same-sub overlap');
});

test('refresh failure keeps the saved rows (with a notice); first-load failure shows an error, never an eternal spinner', async () => {
  const { c, el, state } = txCtx();
  c.Tx.sub = 'all'; await c.Tx.render();
  assert.ok(el.innerHTML.includes('txrow'));
  const key = [...c.Tx._cache.keys()][0];
  c.Tx._cache.get(key).ts -= 61000;                        // age the entry past the 60s freshness window
  state.issuerImpl = async () => { throw new Error('Read request timed out: account_tx'); };
  await c.Tx.render();
  assert.ok(el.innerHTML.includes('txrow'), 'saved rows still on screen after the failed refresh');
  assert.ok(el.innerHTML.includes('saved results'), 'the stale notice is shown');
  const h = txCtx({ linesImpl: async () => { throw new Error('boom'); } });
  h.c.Tx.sub = 'holders'; await h.c.Tx.render();
  assert.ok(h.el.innerHTML.includes('Could not load'), 'no-cache failure paints the error state');
  assert.ok(!h.el.innerHTML.includes('spinner'), 'and it is not a spinner');
});

test('wallet scoping: My Trades is keyed by wallet — switching wallets never leaks the previous list', async () => {
  const { c, el, state } = txCtx();
  c.Tx.sub = 'my'; await c.Tx.render();
  assert.equal(state.accountCalls, 1);
  c.Wallet.addr = 'rWALLET_B'; await c.Tx.render();
  assert.equal(state.accountCalls, 2, 'a different wallet fetches its own trades');
  c.Wallet.addr = 'rWALLET_A'; await c.Tx.render();
  assert.equal(state.accountCalls, 2, 'returning to wallet A paints its cache — no refetch, no leak');
  assert.ok(el.innerHTML.includes('txrow'));
});

test('limit orders: a revisit paints the saved snapshot instantly and still revalidates behind it', async () => {
  const { c, el, state } = txCtx();
  c.Tx.sub = 'limit'; await c.Tx.render();
  assert.equal(state.limitCalls, 1);
  assert.ok(el._host.innerHTML.includes('ORDERS') || el.innerHTML.includes('ORDERS'));
  const p = c.Tx.render();
  assert.ok(el.innerHTML.includes('ORDERS'), 'the saved snapshot paints instantly on revisit');
  await p;
  assert.equal(state.limitCalls, 2, 'and a fresh loadOpen revalidates anyway (actionable state)');
});

test('shared issuer flight (Data layer): concurrent All/Traders calls = ONE account_tx; failures are not memoized', async () => {
  const dc = vm.createContext({
    Map, Set, Promise, Date, Math, Number, JSON, Error, Object,
    now: () => Date.now(),
    TK: () => ({ issuer: 'rISSUER', currency: 'TOK' }),
    curCode: (x) => x, curCanon: (x) => x, curDisplay: (x) => x,
    lsGet: (k, d) => d, lsSet: () => {},
    DBG: { info() {}, warn() {}, error() {} },
    CONFIG: {}, xrpltoKey: () => '', xrpltoAuth: (u) => ({ url: u, headers: {} }),
    fetch: async () => { throw new Error('unused'); },
  });
  const pStart = source.indexOf('/* PROOF-PREDICATE:BEGIN');
  const pEnd = source.indexOf('/* PROOF-PREDICATE:END */');
  vm.runInContext(source.slice(pStart, pEnd + '/* PROOF-PREDICATE:END */'.length), dc);
  const start = source.indexOf('const Data = {');
  const end = source.indexOf('const App = {');
  vm.runInContext(source.slice(start, end) + '\nglobalThis.Data = Data;', dc);
  let reqs = 0, fail = false;
  dc.XRPL = { req: async () => { reqs++; if (fail) throw new Error('node down'); return { result: { transactions: [] } }; } };
  dc.Data.parseTxList = () => TRADES;
  const [a, b] = await Promise.all([dc.Data.issuerTrades('rISSUER', 'TOK'), dc.Data.issuerTrades('rISSUER', 'TOK')]);
  assert.equal(reqs, 1, 'two concurrent callers shared one flight');
  assert.equal(a.trades, b.trades, 'both received the same parsed result');
  await dc.Data.issuerTrades('rISSUER', 'TOK');
  assert.equal(reqs, 1, 'a call inside the freshness window reuses the memo');
  fail = true;
  await assert.rejects(dc.Data.issuerTrades('rOTHER', 'TOK'));
  fail = false;
  await dc.Data.issuerTrades('rOTHER', 'TOK');
  assert.equal(reqs, 3, 'the failure was not memoized — the retry fetched again and succeeded');
});
