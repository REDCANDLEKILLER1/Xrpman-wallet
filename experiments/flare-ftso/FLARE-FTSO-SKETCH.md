# Flare FTSOv2 price-oracle integration — design sketch (experimental)

> **Status:** side-branch experiment (`claude/flare-ftso-experiment`). **Not on `main`.** Nothing here
> changes the live app. Goal: harden the app's **XRP/USD reference price** using Flare's on-chain
> oracle, and lay the groundwork for a later "trade on the XRPL EVM sidechain" phase.

## TL;DR of the research
- **Flare** is a separate EVM (smart-contract) Layer-1. Its **FTSOv2** is a decentralized, sub-2-second
  **price oracle** you read with a single `eth_call` — **no API key, no rate limits.**
- It covers **XRP and majors (BTC/ETH/FLR/…)**, **not** micro-cap XRPL tokens. So for us it's a
  *reference price* (XRP/USD for the header chip + USD chart axis), **not** a replacement for the
  AMM/DEX quotes that price `$XRPMAN` and friends.
- This is the **highest-value / lowest-effort** Flare touchpoint for this app, because we've fought
  xrpl.to/CoinGecko **429s** all along and XRP/USD is the one external price the whole app leans on.

## What's verified vs. needs a real-browser check
| Thing | Value | Confidence |
|---|---|---|
| ContractRegistry (all Flare nets) | `0xaD67FE66660Fb8dFE9d6b1b4240d8650e30F6019` | from Flare docs/search ✓ |
| Flare mainnet RPC | `https://flare-api.flare.network/ext/C/rpc` | ✓ |
| Resolve FtsoV2 | `ContractRegistry.getContractAddressByName('FtsoV2')` | ✓ pattern; confirm method name on-chain |
| Read a feed | `FtsoV2.getFeedById(bytes21) → (uint256 value, int8 decimals, uint64 timestamp)`; price = `value / 10**decimals` | ✓ pattern; confirm return tuple/mutability |
| Feed-ID format | bytes21 = `01`(crypto) + ASCII(name) + zero-pad. FLR/USD = `0x01464c522f55534400…` | ✓ (docs example) |
| XRP/USD feed id | `0x015852502f55534400000000000000000000000000` | derived from format ✓ |

> The sandbox here has **no outbound network to Flare**, so the exact `getFeedById` ABI tuple and the
> registry method name are **code-level correct but not yet run live**. `ftso-demo.html` is built to be
> opened in a normal browser to confirm end-to-end before anything goes near `main`.

## Try it
Open **`experiments/flare-ftso/ftso-demo.html`** in a browser → **Fetch from Flare** pulls live
XRP/BTC/ETH/FLR USD straight off-chain; **Compare vs app source** sanity-checks Flare XRP/USD against
CoinGecko (should agree within ~1%).

## How it drops into the app (minimal, additive, fallback-safe)
The app already has one XRP/USD entry point — `App.refreshXrpUsd()` — which sets `Chart._xrpUsd` and the
header USD chip, today from `xrpl.to status → CoinGecko`. We make Flare the **primary**, keep the existing
chain as **fallback**, and never block the UI:

```
XRP/USD wanted
   └─ FlareFTSO.xrpUsd()   (on-chain, cached ~30s)   ──ok──▶ use it
        └─ on error/timeout ▶ existing xrpl.to status ▶ CoinGecko   (unchanged)
```

- New code lives in **one object** (`FlareFTSO`, see `flare-ftso.module.js`) — drop it in above `const App`.
- `ethers` is **lazy-loaded from CDN on first use** (same pattern as `force-graph`/`lightweight-charts`),
  so it adds **zero weight** unless/until Flare pricing is actually used.
- A `CONFIG.flareFtso = true|false` flag gates it; off = today's exact behaviour.
- **Touches nothing money-related:** read-only oracle, no signing, no new wallet, no XRPL change.

### The only change inside the app would be ~3 lines in `App.refreshXrpUsd()`:
```js
// try the on-chain oracle first (no rate limits); fall through to the current sources on any miss
if (CONFIG.flareFtso) { try { const p = await FlareFTSO.xrpUsd(); if (p > 0) { this._setXrpUsd(p, 'flare'); return; } } catch {} }
// …existing xrpl.to → CoinGecko code stays exactly as-is…
```

## Security / wallet posture
- **Read-only.** `eth_call` to a public RPC. No private keys, no Flare wallet, no transactions, no bridge.
- New runtime dependency = **ethers from a CDN** (supply-chain surface). For a wallet, before main:
  **pin a full version + add SRI**, or self-host `ethers.umd.min.js`. (Same note we made for `force-graph`.)
- New outbound host: `flare-api.flare.network` (+ the ethers CDN). Both would need adding to any allow-list.

## Phase 2+ roadmap (bigger builds — flagged, not started)
Ordered by value-for-effort for *this* app:

1. **FTSO reference price** *(this sketch)* — small, read-only. **Do first.**
2. **More oracle reads** — show majors, or a USD value for any token that has an FTSO feed; same `eth_call`.
3. **FAssets / FXRP awareness** — read-only: show a user's FXRP balance / where XRP can go in Flare DeFi.
   Medium effort, still no XRPL change.
4. **Trade on the XRPL EVM sidechain** — the big one. Real expansion:
   - Different account model: **MetaMask / EVM wallet** connect (not just Xaman/seed) + EIP-1193 plumbing.
   - Different token standard: **ERC-20**, not XRPL issued currencies; new "balance" + "swap" paths
     (a DEX router contract, not `amm_info`/`account_lines`).
   - **XRP as gas**, bridged via **Axelar**; bridge UX + gas estimation.
   - New RPC + chain config + explorer.
   - Verdict: a parallel "EVM mode," not a tweak. Worth scoping separately once #1–#3 prove the plumbing.

## Why keep this off `main` for now
Everything we ship to `main` today is XRPL-native and battle-tested with real testers. Flare/EVM adds a new
chain, a new dependency, and (for trading) a new wallet model. Proving the read-only oracle here first lets
us adopt the safe 80% (better XRP/USD) without destabilising the live app — and decide on the big EVM
build with eyes open.
