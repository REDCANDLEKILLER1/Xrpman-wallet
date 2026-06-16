// ─────────────────────────────────────────────────────────────────────────────
// FlareFTSO — drop-in, read-only XRP/USD (and majors) from Flare's on-chain FTSOv2
// oracle. No API key, no rate limits. EXPERIMENTAL — side-branch only, not on main.
//
// Integration (when ready): paste this object into index.html just above `const App = {`,
// add `flareFtso: true` to CONFIG, and make App.refreshXrpUsd() try FlareFTSO.xrpUsd() first
// (see FLARE-FTSO-SKETCH.md). ethers is lazy-loaded from CDN on first use, exactly like the
// app already lazy-loads force-graph — so it costs nothing until Flare pricing is actually used.
//
// Before main: pin ethers to a full version + add SRI (or self-host), and allow-list
// flare-api.flare.network. Read-only: never signs, never touches the seed or any XRPL call.
// ─────────────────────────────────────────────────────────────────────────────
const FlareFTSO = {
  RPC: 'https://flare-api.flare.network/ext/C/rpc',
  REGISTRY: '0xaD67FE66660Fb8dFE9d6b1b4240d8650e30F6019',   // Flare ContractRegistry (same on all Flare nets)
  ETHERS_CDN: 'https://cdnjs.cloudflare.com/ajax/libs/ethers/6.13.4/ethers.umd.min.js',  // TODO pin+SRI/self-host before main
  _cache: {}, _ftso: null, _libP: null,

  // bytes21 feed id = 01(crypto) + ASCII(name) + zero-pad to 21 bytes. FLR/USD = 0x01464c522f5553440000…
  feedId(name, category = 1) {
    let hex = ''; for (const ch of String(name)) hex += ch.charCodeAt(0).toString(16).padStart(2, '0');
    return '0x' + category.toString(16).padStart(2, '0') + hex.padEnd(40, '0');
  },

  _loadEthers() {
    if (typeof ethers !== 'undefined') return Promise.resolve(ethers);
    if (this._libP) return this._libP;
    this._libP = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = this.ETHERS_CDN;
      s.onload = () => res(window.ethers); s.onerror = () => rej(new Error('ethers CDN blocked'));
      document.head.appendChild(s);
    });
    return this._libP;
  },

  async _contract() {
    if (this._ftso) return this._ftso;
    const e = await this._loadEthers();
    const provider = new e.JsonRpcProvider(this.RPC);
    const registry = new e.Contract(this.REGISTRY,
      ['function getContractAddressByName(string) view returns (address)'], provider);
    const addr = await registry.getContractAddressByName('FtsoV2');
    this._ftso = new e.Contract(addr,
      ['function getFeedById(bytes21) view returns (uint256 value, int8 decimals, uint64 timestamp)'], provider);
    return this._ftso;
  },

  // Read one feed (e.g. 'XRP/USD'); cached ~30s. Returns a Number price, or null on any failure.
  async price(sym) {
    const c = this._cache[sym];
    if (c && Date.now() - c.ts < 30000) return c.p;
    try {
      const ftso = await this._contract();
      const [value, decimals] = await ftso.getFeedById(this.feedId(sym));
      const p = Number(value) / 10 ** Number(decimals);
      if (p > 0) { this._cache[sym] = { p, ts: Date.now() }; return p; }
    } catch (e) { try { DBG.warn('FlareFTSO ' + sym + ': ' + (e && e.message)); } catch {} }
    return null;
  },

  xrpUsd() { return this.price('XRP/USD'); }
};
