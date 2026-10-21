// PR #55 Ticket 1 — wallet isolation: stale cost basis must never leak across a wallet switch,
// and a stale wallet's async work (snapshot / history scan, success OR failure path) must never
// publish into the new wallet's state. Read-only VM-slice tests — never signs or submits.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const assert = require('node:assert/strict'), { test } = require('node:test');
const source = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'index.html'), 'utf8');
const flush = () => new Promise(setImmediate);

function baseCtx() {
  let time = 1791239000000;
  const store = {};
  const els = {};
  const el = id => els[id] || (els[id] = { innerHTML: '', textContent: '', style: {}, classList: { toggle() {}, remove() {}, add() {} }, disabled: false });
  const c = vm.createContext({
    Map, Set, Promise, Date, Math, Number, JSON, Error,
    now: () => time,
    $: el,
    t: x => x,
    I18N: { t: x => x },
    short: x => String(x).slice(0, 8),
    fmt: n => String(n),
    curCode: x => x, curDisplay: x => '$' + x,
    isLPCurrency: x => String(x).startsWith('LP'),
    lsGet: (k, d) => (k in store ? store[k] : d),
    lsSet: (k, v) => { store[k] = v; },
    toast() {}, Confirm: { close() {}, show() {} },
    DBG: { info() {}, warn() {}, error() {} },
    setTimeout: (fn) => 0, clearTimeout() {},
    setInterval: () => 0, clearInterval() {},
    fetch: () => { throw new Error('fetch not mocked'); },
  });
  c.store = store; c.el = el;
  c.flush = flush;
  return c;
}

function portfolioCtx() {
  const c = baseCtx();
  const start = source.indexOf('const Portfolio = {');
  const end = source.indexOf('\n};', start) + 3;
  c.Wallet = { addr: 'rA', _xrpBal: 100, _balanceGen: 0 };
  c.App = { tab: 'portfolio' };
  c.Chart = { _xrpUsd: 2 };
  c.Data = { reqLog: [] };
  c.WalletScan = { _valid: () => false };
  c.POOL_OFFLINE = 'POOL OFFLINE';
  vm.runInContext(source.slice(start, end) + '\nglobalThis.Portfolio = Portfolio;', c);
  return c;
}

const CB = { avg: 0.1, qty: 100, realized: 0, firstTs: 1, buys: 2, partial: false };
const LINE_X = { currency: 'X', account: 'rISS', balance: '100' };
function buyTxFor(addr) {
  return {
    tx: { TransactionType: 'Payment', Account: addr, Fee: '10', date: 800000000 },
    meta: { AffectedNodes: [
      { ModifiedNode: { LedgerEntryType: 'RippleState',
        FinalFields: { Balance: { currency: 'X', value: '100' }, HighLimit: { issuer: 'rISS' }, LowLimit: { issuer: addr } },
        PreviousFields: { Balance: { currency: 'X', value: '0' } } } },
      { ModifiedNode: { LedgerEntryType: 'AccountRoot', FinalFields: { Account: addr, Balance: '90000000' }, PreviousFields: { Balance: '100000000' } } },
    ] },
  };
}

test('reset() clears positions, history and ownership stamps', () => {
  const c = portfolioCtx();
  const P = c.Portfolio;
  P._positions = [{ issuer: 'rISS', code: 'X', cb: CB }]; P._positionsOwner = 'rA'; P._positionsGen = 0;
  P._txRaw = [{ tx: {} }]; P._txAddr = 'rA'; P._exhausted = true;
  P._total = 42; P._lpVal = 3; P._totalPnl = 1; P._totalCost = 9;
  P.reset();
  assert.equal(P._positions, null, 'positions cleared');
  assert.equal(P._positionsOwner, null);
  assert.equal(P._positionsGen, -1);
  assert.equal(P._txRaw, null, 'history cleared');
  assert.equal(P._txAddr, null);
  assert.equal(P._exhausted, false);
  assert.equal(P._total, 0); assert.equal(P._totalPnl, null);
});

test('A→B switch: B snapshot of a shared token inherits NO cost basis from A', async () => {
  const c = portfolioCtx();
  const P = c.Portfolio;
  P._priceXRP = async () => 0.3; P._lpValue = async () => 0;
  P._positions = [{ issuer: 'rISS', code: 'X', currency: 'X', ticker: '$X', balance: 50, price: 0.2, cb: CB }];
  P._positionsOwner = 'rA'; P._positionsGen = 0;
  // switch A→B exactly as Wallet._forgetBalances does: gen bump + Portfolio.reset()
  c.Wallet.addr = 'rB'; c.Wallet._balanceGen = 1; P.reset();
  await P._snapshot('rB', [LINE_X]);
  assert.equal(P._positions.length, 1);
  assert.equal(P._positions[0].cb, null, 'no inherited basis on wallet B');
  assert.equal(P._positionsOwner, 'rB');
  assert.equal(P._positionsGen, 1);
});

test('same wallet + generation: re-snapshot still carries cost basis over', async () => {
  const c = portfolioCtx();
  const P = c.Portfolio;
  P._priceXRP = async () => 0.3; P._lpValue = async () => 0;
  P._positions = [{ issuer: 'rISS', code: 'X', currency: 'X', ticker: '$X', balance: 50, price: 0.2, cb: CB }];
  P._positionsOwner = 'rA'; P._positionsGen = 0;
  await P._snapshot('rA', [LINE_X]);
  assert.equal(P._positions[0].cb.avg, 0.1, 'carry-over preserved for the owning wallet');
});

test('delayed A snapshot landing after the switch is dropped, B state untouched', async () => {
  const c = portfolioCtx();
  const P = c.Portfolio;
  let release; const gate = new Promise(r => { release = r; });
  P._priceXRP = async () => { await gate; return 0.2; };
  P._lpValue = async () => 0;
  const run = P._snapshot('rA', [LINE_X]);
  c.Wallet.addr = 'rB'; c.Wallet._balanceGen = 1; P.reset();   // switch mid-valuation
  release();
  await run;
  assert.equal(P._positions, null, 'stale snapshot never published');
  assert.equal(P._positionsOwner, null);
});

test('scan publishes history + persists cost basis for the current wallet', async () => {
  const c = portfolioCtx();
  const P = c.Portfolio;
  P._positions = [{ issuer: 'rISS', code: 'X', currency: 'X', ticker: '$X', balance: 100, price: 0.2 }];
  P._positionsOwner = 'rA'; P._positionsGen = 0;
  P._txAddr = 'rA';
  c.XRPL = { req: async () => ({ result: { transactions: [buyTxFor('rA')], marker: null } }) };
  await P._scan('rA', 0);
  assert.equal(P._txRaw.length, 1);
  assert.equal(P._txAddr, 'rA');
  assert.equal(P._scanGen, 0);
  const saved = c.store['pfCb_rA'];
  assert.ok(saved && saved.positions[0].cb.avg > 0.09, 'cost basis persisted under pfCb_rA');
});

test('failed history page AFTER the switch publishes nothing new and does not clobber B', async () => {
  const c = portfolioCtx();
  const P = c.Portfolio;
  P._positions = [{ issuer: 'rISS', code: 'X', currency: 'X', ticker: '$X', balance: 100, price: 0.2 }];
  P._txAddr = 'rA';
  let calls = 0, rejectPage2;
  c.XRPL = { req: () => {
    calls++;
    if (calls === 1) return Promise.resolve({ result: { transactions: [buyTxFor('rA')], marker: 'm1' } });
    return new Promise((_, rej) => { rejectPage2 = rej; });
  } };
  const run = P._scan('rA', 0);
  await flush(); await flush();   // page 1 consumed (progressively published while A was current), page 2 in flight
  // switch to B mid-scan; B's render marks its own scan intent
  c.Wallet.addr = 'rB'; c.Wallet._balanceGen = 1; P.reset(); P._txAddr = 'rB';
  rejectPage2(new Error('net down'));   // A's second page fails AFTER the switch
  await run;
  assert.equal(P._txRaw, null, 'partial A history never (re)published into B');
  assert.equal(P._txAddr, 'rB', "B's scan marker not clobbered by A's failure path");
  assert.equal(c.store['pfCb_rB'], undefined, "no cache write under B from A's scan");
  assert.notEqual(c.el('pfScanNote').textContent, 'POOL OFFLINE', "A's error not displayed in B's UI");
});

test('progressive publish: page 1 paints history + cost basis before the scan finishes (round 2)', async () => {
  const c = portfolioCtx();
  const P = c.Portfolio;
  P._positions = [{ issuer: 'rISS', code: 'X', currency: 'X', ticker: '$X', balance: 100, price: 0.2 }];
  const seenOpts = [];
  let calls = 0, resolvePage2;
  c.XRPL = { req: (r, o) => {
    seenOpts.push(o); calls++;
    if (calls === 1) return Promise.resolve({ result: { transactions: [buyTxFor('rA')], marker: 'm1' } });
    return new Promise(res => { resolvePage2 = res; });
  } };
  const run = P._scan('rA', 0);
  await flush(); await flush();   // page 1 in, page 2 still in flight
  assert.equal(P._txRaw.length, 1, 'history visible after the FIRST page, not the last');
  assert.equal(P._txAddr, 'rA');
  assert.equal(P._exhausted, false, 'partial publish is flagged incomplete');
  assert.ok(c.store['pfCb_rA'], "A's own cost-basis cache written from page 1");
  assert.equal(seenOpts[0].foreground, true, 'portfolio on screen → foreground lane');
  resolvePage2({ result: { transactions: [], marker: null } });
  await run;
  assert.equal(P._exhausted, true, 'completion still lands and marks the scan exhausted');
  assert.equal(P._scanGen, 0, 'generation stamped at completion');
});

test('A→B→A: the newest requested scan still runs and publishes', async () => {
  const c = portfolioCtx();
  const P = c.Portfolio;
  P._txAddr = 'rA';
  let release; const gate = new Promise(r => { release = r; });
  let n = 0;
  c.XRPL = { req: async () => { n++; if (n === 1) await gate; return { result: { transactions: [], marker: null } }; } };
  const run = P._scan('rA', 0);
  await flush();
  P._scan('rB', 1);              // queued behind the running scan
  P._scan('rA', 2);              // newest request wins the queue slot
  c.Wallet.addr = 'rA'; c.Wallet._balanceGen = 2;   // user lands back on A at gen 2
  release();
  await run;
  await flush(); await flush(); await flush();
  assert.equal(P._txAddr, 'rA');
  assert.equal(P._scanGen, 2, 'gen-2 scan for A published');
  assert.ok(Array.isArray(P._txRaw) && P._txRaw.length === 0);   // (deepEqual across VM realms is reference-strict — check shape instead)
});
