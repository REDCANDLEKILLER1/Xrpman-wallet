// PR #55 Ticket 3 — APP_VERSION bump: PWA._checkVersion() compares the deployed index.html's
// APP_VERSION against the running build; identical strings mean installed users never update
// on warm resume. These tests pin the bump, pin WHATS_NEW_VER as untouched, and prove the
// updater detects a newer deployed build and reloads exactly once.
// Rounds 12–13 — the BOOT GATE: the app does not run unless the build is CONFIRMED current.
// Successive-boot tests retain BOTH storage objects between simulated boots (round 13, DOT
// ticket — the round-12 session guard survived its own reload and stranded stale builds).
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
  const ss = opts.ss || {};
  const lsStore = opts.lsStore || {};
  const elStub = () => ({ style: {}, children: [], appendChild() {}, addEventListener() {} });
  const c = vm.createContext({
    Map, Set, Promise, Date, Math, Number, JSON, Error,
    APP_VERSION: appVersion,
    navigator: { onLine: true, serviceWorker: null, userAgent: 'test', platform: 'test', maxTouchPoints: 0 },
    window: { addEventListener() {}, matchMedia: () => ({ matches: false }) },
    document: { addEventListener() {}, hidden: false, createElement: elStub, body: { appendChild() {} }, getElementById: () => null },
    sessionStorage: { getItem: k => (k in ss ? ss[k] : null), setItem: (k, v) => { ss[k] = String(v); }, removeItem: k => { delete ss[k]; } },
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

test('warm resume: newer deployed build → toast + reload, exactly once per page lifetime', async () => {
  const { c, calls } = pwaCtx('v9.9.9-from-the-future');
  await c.PWA._checkVersion(true);
  assert.equal(calls.reloads, 1, 'updater reloads onto the new build');
  assert.ok(calls.toasts.some(m => /Updating to the latest version/.test(m)), 'update toast shown');
  await c.PWA._checkVersion(true);   // same page lifetime: navigation already scheduled — no second one
  assert.equal(calls.reloads, 1, 'no double navigation within one page lifetime');
  assert.equal(calls.replaces.length, 0);
});

test('warm resume: same deployed build → no reload, no toast', async () => {
  const { c, calls } = pwaCtx(appVersion);
  await c.PWA._checkVersion(true);
  assert.equal(calls.reloads, 0);
  assert.equal(calls.toasts.length, 0);
});

test('boot gate: current build boots', async () => {
  const { c, calls } = pwaCtx(appVersion);
  assert.equal(await c.PWA._gateBoot(), 'current');
  assert.equal(calls.reloads + calls.replaces.length, 0);
});

test('successive boots, storages retained: plain reload → cache-busted escalation → budget exhausted → recovery screen, stale NEVER boots (round 13, DOT repro)', async () => {
  const ss = {}, lsStore = {};
  const boot = () => pwaCtx('v9.9.9-from-the-future', { ss, lsStore });
  // Boot 1: first attempt — plain reload.
  const b1 = boot();
  assert.equal(await b1.c.PWA._gateBoot(), 'stale-updating');
  assert.equal(b1.calls.reloads, 1);
  assert.equal(b1.calls.replaces.length, 0);
  assert.equal(lsStore['vGate'].tries, 1);
  // Boot 2: the plain reload landed the SAME stale build (both storages retained — the
  // round-12 session guard would have waved this boot through). Must ESCALATE, not boot.
  const b2 = boot();
  assert.equal(await b2.c.PWA._gateBoot(), 'stale-updating', 'a failed plain reload must escalate, never boot stale');
  assert.equal(b2.calls.reloads, 0, 'no second plain reload');
  assert.equal(b2.calls.replaces.length, 1, 'cache-busted navigation');
  assert.ok(b2.calls.replaces[0].includes('_v=v9.9.9-from-the-future'));
  assert.equal(lsStore['vGate'].tries, 2);
  // Boot 3: third attempt, still cache-busted.
  const b3 = boot();
  assert.equal(await b3.c.PWA._gateBoot(), 'stale-updating');
  assert.equal(b3.calls.replaces.length, 1);
  assert.equal(lsStore['vGate'].tries, 3);
  // Boot 4: budget exhausted → recovery screen, NO navigation, and still no boot.
  const b4 = boot();
  assert.equal(await b4.c.PWA._gateBoot(), 'stale-exhausted');
  assert.equal(b4.calls.reloads + b4.calls.replaces.length, 0, 'exhausted: no further automatic navigation');
  assert.ok(b4.c.PWA._gateScreenEl, 'the recovery screen is shown');
});

test('boot gate: UNKNOWN verdict (version check unreachable) → recovery screen, no boot, no navigation (round 13)', async () => {
  const { c, calls } = pwaCtx('ignored', { fetchThrows: true });
  assert.equal(await c.PWA._gateBoot(), 'unknown', 'unverifiable must not silently run');
  assert.equal(calls.reloads + calls.replaces.length, 0);
  assert.ok(c.PWA._gateScreenEl, 'the recovery screen is shown');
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
