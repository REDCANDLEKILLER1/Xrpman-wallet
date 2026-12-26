// NFT fetch speed (phone log 2026-12-26): one xrplcluster tooBusy pushed the vault onto the
// governed websocket, which sat behind a 30s backpressure window — 53s before the list landed.
// Fixes pinned here: (1) the cluster retries once after an overload error; (2) once the
// websocket hedge is running, the first NON-EMPTY answer wins instead of the websocket being
// awaited to completion; (3) account_nfts rides governor priority 1 so backpressure cannot
// park it behind background reads; (4) the saved-list TTL is 30 days so the warm paint almost
// always lands. Read-only VM-slice tests — never signs or submits.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const assert = require('node:assert/strict'), { test } = require('node:test');
const source = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'index.html'), 'utf8');

function nftCtx(overrides) {
  const c = vm.createContext(Object.assign({
    Map, Set, Promise, Date, Math, Number, JSON, Error, Object, AbortSignal,
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {},
    short: a => String(a).slice(0, 8) + '…',
    DBG: { info() {}, warn() {}, error() {} },
  }, overrides));
  const start = source.indexOf('const NFT = {');
  const end = source.indexOf('\n};', start) + 3;
  assert.ok(start > 0 && end > start, 'NFT slice found');
  vm.runInContext(source.slice(start, end) + '\nglobalThis.NFT = NFT;', c);
  return c;
}

test('cluster overload (tooBusy) is retried once and the retry answer is used', async () => {
  let fetches = 0, wsCalls = 0;
  const c = nftCtx({
    fetch: async () => {
      fetches++;
      if (fetches === 1) return { json: async () => ({ result: { error: 'tooBusy' } }) };
      return { json: async () => ({ result: { account_nfts: [{ NFTokenID: 'RETRIED' }] } }) };
    },
    XRPL: { req: async () => { wsCalls++; return { result: { account_nfts: [] } }; } },
  });
  const out = await c.NFT._fetchNfts('rSOMEWALLET');
  assert.equal(fetches, 2, 'cluster was retried after the overload error');
  assert.equal(out.length, 1);
  assert.equal(out[0].NFTokenID, 'RETRIED', 'the retry answer won');
  assert.equal(wsCalls, 0, 'websocket never needed once the retry landed');
});

test('a stuck websocket no longer holds the vault hostage when the cluster recovers', async () => {
  let fetches = 0;
  const c = nftCtx({
    fetch: async () => {
      fetches++;
      if (fetches === 1) return { json: async () => ({ result: { error: 'tooBusy' } }) };
      return { json: async () => ({ result: { account_nfts: [{ NFTokenID: 'CLUSTER' }] } }) };
    },
    // The 2026-12-26 failure shape: the governed websocket simply does not come back.
    XRPL: { req: () => new Promise(() => {}) },
  });
  const t0 = Date.now();
  const out = await c.NFT._fetchNfts('rSOMEWALLET');
  assert.equal(out.length, 1);
  assert.equal(out[0].NFTokenID, 'CLUSTER', 'cluster retry beat the stuck websocket');
  assert.ok(Date.now() - t0 < 6000, 'returned on the cluster retry, not on a websocket timeout');
});

test('account_nfts rides governor priority 1 (backpressure cannot park it)', () => {
  const p1 = source.match(/if \(\/\^\(book_offers\|gateway_balances([^)]*)\)\$\/\.test\(c\)\) return 1;/);
  assert.ok(p1 && p1[1].includes('account_nfts'), 'account_nfts is in the priority-1 group');
  const p3 = source.match(/if \(\/\^\(account_objects\|ledger_entry\|nft_sell_offers\|nft_buy_offers([^)]*)\)\$\/\.test\(c\)\) return 3;/);
  assert.ok(p3 && !p3[1].includes('account_nfts'), 'account_nfts is out of the priority-3 group');
});

test('saved NFT list TTL is 30 days so the warm paint almost always lands', () => {
  assert.ok(source.includes('LIST_TTL: 2592e6'), 'LIST_TTL is 30 days in ms');
});

test('scan status narrates the stage into the spinner message (no silent mystery)', async () => {
  const el = { textContent: '' };
  let fetches = 0;
  const c = nftCtx({
    document: { getElementById: id => (id === 'nftScanMsg' ? el : null) },
    fetch: async () => {
      fetches++;
      if (fetches === 1) return { json: async () => ({ result: { error: 'tooBusy' } }) };
      return { json: async () => ({ result: { account_nfts: [{ NFTokenID: 'N1' }] } }) };
    },
    XRPL: { req: async () => ({ result: { account_nfts: [] } }) },
  });
  c.NFT._scanT0 = Date.now();
  const out = await c.NFT._fetchNfts('rSOMEWALLET');
  assert.equal(out.length, 1);
  assert.ok(el.textContent.includes('another try'), 'retry stage was painted, got: ' + el.textContent);
  // Elapsed seconds append once the wait runs long.
  c.NFT._scanT0 = Date.now() - 7000;
  c.NFT._paintScanMsg();
  assert.ok(/· 7s$/.test(el.textContent), 'elapsed seconds appended, got: ' + el.textContent);
});

test('version + service worker bumped for this change set', () => {
  const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
  assert.ok(source.includes("const APP_VERSION = 'v2.6.157-hybrid-xrpla-history'"));
  assert.ok(sw.includes("const CACHE = 'xrpman-shell-v9'"));
});
