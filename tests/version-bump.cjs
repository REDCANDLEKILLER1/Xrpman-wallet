// PR #55 Ticket 3 — APP_VERSION bump: PWA._checkVersion() compares the deployed index.html's
// APP_VERSION against the running build; identical strings mean installed users never update
// on warm resume. These tests pin the bump, pin WHATS_NEW_VER as untouched, and prove the
// updater detects a newer deployed build and reloads exactly once.
// Read-only VM-slice tests — never signs or submits.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const assert = require('node:assert/strict'), { test } = require('node:test');
const source = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'index.html'), 'utf8');

const appVersion = (source.match(/const APP_VERSION = '([^']+)'/) || [])[1];
const whatsNewVer = (source.match(/const WHATS_NEW_VER = '([^']+)'/) || [])[1];

test('APP_VERSION is bumped off the PR #55 base string', () => {
  assert.ok(appVersion, 'APP_VERSION present');
  assert.notEqual(appVersion, 'v2.6.129-inbox-offer-decline', 'must differ from the build PR #55 branched from');
});

test('WHATS_NEW_VER is deliberately untouched (small fixes never re-fire the walkthrough)', () => {
  assert.equal(whatsNewVer, 'wn-2026-09-19-amounts');
});

function pwaCtx(deployedVersion, opts = {}) {
  const calls = { reloads: 0, toasts: [], replaces: [] };
  const ss = {};
  const lsStore = {};
  const c = vm.createContext({
    Map, Set, Promise, Date, Math, Number, JSON, Error,
    APP_VERSION: appVersion,
    navigator: { onLine: true, serviceWorker: null, userAgent: 'test', platform: 'test', maxTouchPoints: 0 },
    window: { addEventListener() {}, matchMedia: () => ({ matches: false }) },
    document: { addEventListener() {} },
    sessionStorage: { getItem: k => (k in ss ? ss[k] : null), setItem: (k, v) => { ss[k] = String(v); } },
    location: { reload: () => { calls.reloads++; }, replace: (u) => { calls.replaces.push(u); }, pathname: '/' },
    setTimeout: (fn) => { fn(); return 0; }, clearTimeout() {},
    setInterval: () => 0, clearInterval() {},
    $: () => null,
    toast: (msg) => { calls.toasts.push(msg); },
    lsGet: (k, d) => (k in lsStore ? lsStore[k] : d),
    lsSet: (k, v) => { lsStore[k] = v; },
    DBG: { info() {}, warn() {}, error() {} },
    fetch: opts.fetchThrows ? (async () => { throw new Error('network down'); }) : (async () => ({ ok: true, status: 200, text: async () => "const APP_VERSION = '" + deployedVersion + "';" })),
  });
  const start = source.indexOf('const PWA = {');
  const end = source.indexOf('\n};', start) + 3;
  assert.ok(start > 0 && end > start, 'PWA slice found');
  vm.runInContext(source.slice(start, end) + '\nglobalThis.PWA = PWA;', c);
  return { c, calls, ss, lsStore };
}

test('warm resume: newer deployed build → toast + reload, exactly once', async () => {
  const { c, calls, ss } = pwaCtx('v9.9.9-from-the-future');
  await c.PWA._checkVersion(true);
  assert.equal(calls.reloads, 1, 'updater reloads onto the new build');
  assert.ok(calls.toasts.some(m => /Updating to the latest version/.test(m)), 'update toast shown');
  assert.equal(ss['vReloadTo'], 'v9.9.9-from-the-future');
  await c.PWA._checkVersion(true);   // loop guard: same target must not reload again
  assert.equal(calls.reloads, 1, 'no reload loop');
});

test('warm resume: same deployed build → no reload, no toast', async () => {
  const { c, calls } = pwaCtx(appVersion);
  await c.PWA._checkVersion(true);
  assert.equal(calls.reloads, 0);
  assert.equal(calls.toasts.length, 0);
});

test('boot gate: stale build halts and updates before anything runs (round 12)', async () => {
  const { c, calls } = pwaCtx('v9.9.9-from-the-future');
  const proceed = await c.PWA._gateBoot();
  assert.equal(proceed, false, 'boot must NOT proceed on a stale build');
  assert.equal(calls.reloads, 1, 'the update reload was started');
});

test('boot gate: current build proceeds', async () => {
  const { c, calls } = pwaCtx(appVersion);
  assert.equal(await c.PWA._gateBoot(), true);
  assert.equal(calls.reloads, 0);
});

test('boot gate: unreachable version check fails OPEN — the terminal is never bricked by a network hiccup (round 12)', async () => {
  const { c, calls } = pwaCtx('ignored', { fetchThrows: true });
  assert.equal(await c.PWA._gateBoot(), true, 'unknown version → proceed under the periodic checker');
  assert.equal(calls.reloads, 0);
});

test('update escalation: a repeat attempt navigates cache-busted instead of trusting a plain reload (round 12)', async () => {
  const { c, calls, lsStore } = pwaCtx('v9.9.9-from-the-future');
  lsStore['vGate'] = { target: 'v9.9.9-from-the-future', tries: 1, day: Date.now() };   // one plain reload already failed to land this target
  await c.PWA._checkVersion(true);
  assert.equal(calls.reloads, 0, 'no second plain reload');
  assert.equal(calls.replaces.length, 1, 'escalated to a cache-busted navigation');
  assert.ok(calls.replaces[0].includes('_v=v9.9.9-from-the-future'), 'the navigation carries the target version');
  assert.equal(lsStore['vGate'].tries, 2, 'the attempt was accounted across sessions');
});
