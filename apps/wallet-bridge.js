/* ─────────────────────────────────────────────────────────────────────────────
 * wallet-bridge.js — the CONTRACT between the XRPMan wallet host and a mini-app.
 *
 * A mini-app (running in an iframe inside the host) loads this file and gets a small,
 * safe wallet API:
 *
 *     await XRPManWallet.ready()                  → { address, network } | connects
 *     XRPManWallet.address                        → 'rXXXX…' (read-only) once ready
 *     await XRPManWallet.requestSign(txjson, lbl) → { signed, txid } | { signed:false }
 *
 * SECURITY MODEL (this is the whole point):
 *   • The app NEVER receives the seed/private key. It can read the connected ADDRESS and
 *     REQUEST a signature; the HOST shows its own confirm sheet and signs — exactly how
 *     Xaman brokers xApps. A malicious mini-app can, at worst, ask you to sign something
 *     you then see and reject.
 *   • Every message is origin-checked. Same-origin today; an allow-list enables 3rd-party
 *     apps later with the identical API.
 * ───────────────────────────────────────────────────────────────────────────── */
(function () {
  if (window.XRPManWallet) return;
  var HOST = (function () { try { return document.referrer ? new URL(document.referrer).origin : '*'; } catch (e) { return '*'; } })();
  var seq = 0, pending = {};
  var state = { address: null, network: null, ready: false };
  var readyResolvers = [];

  function post(msg) { try { (window.parent || window).postMessage(msg, HOST); } catch (e) {} }

  function onMessage(ev) {
    // Only trust the host window (the page that embedded us). For same-origin that's automatic;
    // HOST tightens it further. Ignore anything from elsewhere.
    if (HOST !== '*' && ev.origin !== HOST) return;
    if (ev.source !== window.parent) return;
    var m = ev.data; if (!m || typeof m !== 'object' || String(m.type || '').indexOf('wallet:') !== 0) return;

    if (m.type === 'wallet:session') {
      state.address = m.address || null; state.network = m.network || 'mainnet'; state.ready = true;
      readyResolvers.splice(0).forEach(function (r) { r({ address: state.address, network: state.network }); });
      if (typeof XRPManWallet._onchange === 'function') { try { XRPManWallet._onchange(state); } catch (e) {} }
      return;
    }
    if (m.id != null && pending[m.id]) {
      var p = pending[m.id]; delete pending[m.id];
      if (m.type === 'wallet:result') p.resolve(m.result);
      else if (m.type === 'wallet:error') p.reject(new Error(m.error || 'request failed'));
    }
  }
  window.addEventListener('message', onMessage);

  function call(action, payload) {
    return new Promise(function (resolve, reject) {
      var id = ++seq; pending[id] = { resolve: resolve, reject: reject };
      post({ type: 'wallet:request', id: id, action: action, payload: payload || {} });
      setTimeout(function () { if (pending[id]) { delete pending[id]; reject(new Error('host timeout')); } }, 120000);
    });
  }

  window.XRPManWallet = {
    get address() { return state.address; },
    get network() { return state.network; },
    isConnected: function () { return !!state.address; },
    onChange: function (cb) { this._onchange = cb; },
    // Resolves once the host has handed us a session (it may prompt the user to connect first).
    ready: function () {
      if (state.ready) return Promise.resolve({ address: state.address, network: state.network });
      post({ type: 'wallet:hello' });   // ask the host to (re)send the session
      return new Promise(function (res) { readyResolvers.push(res); });
    },
    // Ask the host to sign a txjson. Host shows ITS confirm + signs with the user's wallet. Never the seed.
    requestSign: function (txjson, label) { return call('sign', { txjson: txjson, label: label || (txjson && txjson.TransactionType) || 'Transaction' }); },
    // Read-only helper: ask the host to run a public ledger query on the app's behalf (optional convenience).
    ledgerQuery: function (command, params) { return call('ledger', { command: command, params: params || {} }); }
  };

  // Announce ourselves so a host that's already listening can push the session immediately.
  post({ type: 'wallet:hello' });
})();
