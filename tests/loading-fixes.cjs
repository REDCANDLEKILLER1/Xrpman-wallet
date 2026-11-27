// Loading-path fixes: persist/hydrate cost basis, parallel LP valuation, parallel XRP/USD
// sources, foreground tape seed. Read-only VM-slice tests — never signs or submits.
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
  c.advance = ms => { time += ms; };
  c.flush = flush;
  return c;
}

// ── Portfolio slice ─────────────────────────────────────────────────────────────
function portfolioCtx() {
  const c = baseCtx();
  const start = source.indexOf('const Portfolio = {');
  const end = source.indexOf('\n};', start) + 3;
  c.Wallet = { addr: 'rADDR', _xrpBal: 100, _balanceGen: 0 };
  c.App = { tab: 'portfolio' };
  c.Chart = { _xrpUsd: 2 };
  c.Data = { reqLog: [] };
  vm.runInContext(source.slice(start, end) + '\nglobalThis.Portfolio = Portfolio;', c);
  return c;
}

test('scan persists cost basis per wallet', async () => {
  const c = portfolioCtx();
  const buy = {
    tx: { TransactionType: 'Payment', Account: 'rADDR', Fee: '10', date: 800000000 },
    meta: { AffectedNodes: [
      { ModifiedNode: { LedgerEntryType: 'RippleState',
        FinalFields: { Balance: { currency: 'X', value: '100' }, HighLimit: { issuer: 'rISS' }, LowLimit: { issuer: 'rADDR' } },
        PreviousFields: { Balance: { currency: 'X', value: '0' } } } },
      { ModifiedNode: { LedgerEntryType: 'AccountRoot', FinalFields: { Account: 'rADDR', Balance: '90000000' }, PreviousFields: { Balance: '100000000' } } },
    ] },
  };
  c.Portfolio._positions = [{ issuer: 'rISS', code: 'X', currency: 'X', ticker: '$X', balance: 100, price: 0.2 }];
  c.Portfolio._txRaw = [buy];
  c.Portfolio._txAddr = 'rADDR'; c.Portfolio._scanGen = c.Wallet._balanceGen;   // committed-history stamps (PR #55 ticket 1 ownership invariant)
  c.Portfolio._exhausted = true;
  c.Portfolio._applyCostBasis('rADDR');
  const saved = c.store['pfCb_rADDR'];
  assert.ok(saved && saved.ts > 0, 'persisted under pfCb_<addr>');
  assert.equal(saved.positions.length, 1);
  assert.ok(saved.positions[0].cb.avg > 0.09 && saved.positions[0].cb.avg < 0.11, 'avg buy ≈ 0.1 XRP, got ' + saved.positions[0].cb.avg);
});

test('cold snapshot hydrates persisted cost basis with no network', async () => {
  const c = portfolioCtx();
  c.store['pfCb_rADDR'] = { ts: 1791239000000, positions: [{ issuer: 'rISS', code: 'X', cb: { avg: 0.1, qty: 100, realized: 0, firstTs: 1, buys: 2, partial: false } }] };
  let priced = 0;
  c.Portfolio._priceXRP = async () => { priced++; return 0.2; };
  c.Portfolio._lpValue = async () => 0;
  await c.Portfolio._snapshot('rADDR', [{ currency: 'X', account: 'rISS', balance: '100' }]);
  assert.equal(priced, 1);
  const p = c.Portfolio._positions[0];
  assert.equal(p.cb.avg, 0.1, 'hydrated avg buy without a scan');
  assert.match(c.el('pfPositions').innerHTML, /0\.1/, 'rendered row carries the hydrated avg');
});

test('LP lines are valued in parallel, not one-by-one', async () => {
  const c = portfolioCtx();
  const started = [];
  let release;
  const gate = new Promise(r => { release = r; });
  c.Portfolio._priceXRP = async () => 0.2;
  c.Portfolio._lpValue = async lp => { started.push(lp.account); await gate; return 1.5; };
  const lines = [1, 2, 3].map(i => ({ currency: 'LP' + i, account: 'rPOOL' + i, balance: '10' }));
  const run = c.Portfolio._snapshot('rADDR', lines);
  await flush(); await flush();
  assert.deepEqual(started.sort(), ['rPOOL1', 'rPOOL2', 'rPOOL3'], 'all three LP valuations started before any resolved');
  release();
  await run;
  assert.equal(c.Portfolio._lpVal, 4.5, 'LP values summed');
});

// ── refreshXrpUsd: parallel sources ──────────────────────────────────────────────
test('XRP/USD sources race in parallel, priority order wins', async () => {
  const c = baseCtx();
  const fetchStarts = [];
  c.fetch = (url) => {
    fetchStarts.push(url);
    // binance hangs: in production AbortSignal.timeout(7000) rejects it at 7s; here we simulate
    // that abort firing quickly so the test proves the other sources aren't stuck behind it.
    if (url.includes('binance')) return new Promise((_, rej) => setTimeout(() => rej(new Error('aborted')), 100));
    if (url.includes('xrpl.to')) return new Promise(r => setTimeout(() => r({ ok: true, json: async () => ({ exch: { USD: '2.5' } }) }), 50));
    return Promise.resolve({ ok: true, json: async () => ({ ripple: { usd: 9.9 } }) });
  };
  c.Chart = { _xrpUsd: 0 };
  const mStart = source.indexOf('async refreshXrpUsd() {');
  const mEnd = source.indexOf('async refreshHeaderPrice()', mStart);
  const body = source.slice(mStart, mEnd).replace('async refreshXrpUsd() {', 'async function() {').replace(/},\s*$/, '}');
  const t0 = Date.now();
  const price = await new Promise((resolve, reject) => {
    const f = vm.runInContext('(' + body + ')', c);
    f.call({}).then(resolve, reject);
  });
  assert.equal(fetchStarts.length, 3, 'all three sources fired, got ' + fetchStarts.length);
  assert.ok(Date.now() - t0 < 5000, 'did not wait out the hung source');
  assert.equal(price, 2.5, 'first valid in priority order (xrpl.to) won, not the slower CoinGecko');
  assert.equal(c.store['xrpUsdLastGood'].price, 2.5, 'winner persisted as last-good');
});

// ── Tape seed: foreground priority ───────────────────────────────────────────────
test('tape seed requests foreground priority', async () => {
  const c = baseCtx();
  c.TK = () => ({ issuer: 'rISS', currency: 'X' });
  c.TKSYM = () => '$X';
  c.Data = {
    getPool: async () => ({ account: 'rPOOL' }),
    parseTxList: () => [],
  };
  const reqCalls = [];
  c.XRPL = {
    shouldDeferBackground: () => false,
    req: async (q, opts) => { reqCalls.push({ q, opts }); return { result: { transactions: [] } }; },
    get: async () => ({ on() {}, off() {}, isConnected: () => true, request: async () => ({}) }),
  };
  c.Tier = { ofTrade: () => 0, label: () => '', icon: () => '' };
  const start = source.indexOf('const Tape = {');
  const end = source.indexOf('\n};', start) + 3;
  vm.runInContext(source.slice(start, end) + '\nglobalThis.Tape = Tape;', c);
  await c.Tape.start();
  const seed = reqCalls.find(x => x.q.command === 'account_tx');
  assert.ok(seed, 'seed issued an account_tx');
  assert.equal(seed.opts && seed.opts.foreground, true, 'seed is foreground so it jumps the history queue');
});

// ── Tape F1/F2 (phone-test 2026-11-26): bank backfill + re-seed on re-entry ──
test('tape opens with bank history (F1) and re-seeds on re-entry when rows are empty (F2)', async () => {
  const c = baseCtx();
  c.TK = () => ({ issuer: 'rISS', currency: 'X' });
  c.TKSYM = () => '$X';
  const bankTrade = { hash: 'BANK1', ts: 1791239000000 - 3600000, amountXRP: 5, amountTok: 100, priceXRP: 0.05, side: 'buy', maker: 'rBUYER' };
  c.store['ammhist_rPOOL'] = { data: [bankTrade], ts: 1791239000000 };
  let seedTrades = [];
  c.Data = {
    getPool: async () => ({ account: 'rPOOL' }),
    parseTxList: () => seedTrades,
  };
  c.XRPL = {
    shouldDeferBackground: () => false,
    req: async () => ({ result: { transactions: [{}] } }),
    get: async () => ({ on() {}, off() {}, isConnected: () => true, request: async () => ({}) }),
  };
  c.Tier = { ofTrade: () => 0, label: () => '', icon: () => '' };
  const start = source.indexOf('const Tape = {');
  const end = source.indexOf('\n};', start) + 3;
  vm.runInContext(source.slice(start, end) + '\nglobalThis.Tape = Tape;', c);
  await c.Tape.start();
  assert.equal(c.Tape.rows.length, 1, 'F1: bank trade backfilled on open even though the live seed parsed nothing');
  assert.equal(c.Tape.rows[0].hash, 'BANK1');
  // Simulate the phone defect: rows gone, a seed still owed, user re-enters the trades tab.
  c.Tape.rows = []; c.Tape._seen = new Set(); c.Tape._seedNeeded = true;
  seedTrades = [{ hash: 'SEED1', ts: 1791239000000 - 60000, amountXRP: 2, amountTok: 40, priceXRP: 0.05, side: 'sell', maker: 'rSELLER' }];
  c.advance(13000);   // past the seed throttle (POLL_MS)
  await c.Tape.start();   // same-key early return — F2 must re-seed here
  await flush(); await flush();
  assert.ok(c.Tape.rows.some(r => r.hash === 'SEED1'), 'F2: re-entry re-seeded the tape');
  assert.equal(c.Tape._seedNeeded, false);
});

// ── NFT F6 (phone-test 2026-11-26): hedged fetch — cluster error starts the websocket at once ──
test('NFT fetch: cluster error (tooBusy) falls back to websocket immediately, error is not a 0', async () => {
  const c = vm.createContext({
    Map, Set, Promise, Date, Math, Number, JSON, Error, Object, AbortSignal,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
    short: a => String(a).slice(0, 8) + '…',
    DBG: { info() {}, warn() {}, error() {} },
    fetch: async () => ({ json: async () => ({ result: { error: 'tooBusy' } }) }),
    XRPL: { req: async () => ({ result: { account_nfts: [{ NFTokenID: 'NFT1' }] } }) },
  });
  const start = source.indexOf('const NFT = {');
  const end = source.indexOf('\n};', start) + 3;
  assert.ok(start > 0 && end > start, 'NFT slice found');
  vm.runInContext(source.slice(start, end) + '\nglobalThis.NFT = NFT;', c);
  const t0 = Date.now();
  const out = await c.NFT._fetchNfts('rSOMEWALLET');
  assert.equal(out.length, 1, 'websocket answer returned');
  assert.equal(out[0].NFTokenID, 'NFT1');
  assert.ok(Date.now() - t0 < 3000, 'fallback was immediate on cluster error, not hedged at 3s or serial');
});

test('NFT fetch: every source failing returns null (never a fake empty vault)', async () => {
  const c = vm.createContext({
    Map, Set, Promise, Date, Math, Number, JSON, Error, Object, AbortSignal,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
    short: a => String(a).slice(0, 8) + '…',
    DBG: { info() {}, warn() {}, error() {} },
    fetch: async () => { throw new Error('network down'); },
    XRPL: { req: async () => { throw new Error('governed timeout'); } },
  });
  const start = source.indexOf('const NFT = {');
  const end = source.indexOf('\n};', start) + 3;
  vm.runInContext(source.slice(start, end) + '\nglobalThis.NFT = NFT;', c);
  const out = await c.NFT._fetchNfts('rSOMEWALLET');
  assert.equal(out, null, 'all-failed is null — the saved list must survive');
});

// ── Wallet.render: background scans deferred ─────────────────────────────────────
test('wallet render defers background scans off the sync path', () => {
  assert.ok(!source.includes("try { Inbox.refreshCard(); Inbox.scanQuiet(); } catch {}"),
    'sync scanQuiet call is gone from Wallet.render');
  assert.ok(source.includes('this._bgDeferT = setTimeout('), 'deferred timer installed');
  const i = source.indexOf('this._bgDeferT = setTimeout(');
  const block = source.slice(i, i + 600);
  assert.ok(block.includes('Inbox.scanQuiet()') && block.includes('Tickets.scan()') && block.includes('Skyfall.refreshCard()'),
    'inbox/tickets/skyfall scans run in the deferred block');
});
