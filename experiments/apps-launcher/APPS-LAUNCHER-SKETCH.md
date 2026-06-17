# XRPMan Apps launcher + wallet broker — prototype

> **Side branch only (`claude/flare-ftso-experiment`). Not on `main`.** This proves the
> "wallet-as-a-platform" idea — an **Apps** screen that launches mini-apps which stay signed into your
> wallet — without going anywhere near the live single-file app.

## What this is
A runnable demo of the model you described (the Xaman-xApp pattern):
- An **Apps launcher screen**: a foldered grid of app icons, driven by a simple **registry**.
- You tap an app → it opens **inside** the wallet (an iframe), and it's **already signed in** — no
  reconnect. It can read your **address** and **request signatures**, which the host shows and signs.
- **It never gets your seed.** The host is the only signer. Worst a bad app can do is ask you to sign
  something you then see and reject.

## Run it
Open **`experiments/apps-launcher/host.html`** in a browser.
1. It shows a connected wallet (top-right pill) and the **Apps** screen with folders.
2. Tap **⚡ Flare Oracle** → it opens, shows *"Connected as rDg6Q…"* (handed over automatically), and
   reads live prices off-chain.
3. Tap **"✍️ Demo: request a signature"** in the app → the **host** pops its own confirm sheet with the
   tx; Approve or Reject. The app only learns the result. Toggle the wallet pill off to see apps lose the
   session gracefully.

## The pieces (and where each lands in the real app)
```
apps/
  registry.json          ← the catalog: folders + {name, icon, url, status}. Add an app = one entry + a folder.
  wallet-bridge.js        ← the CONTRACT a mini-app loads. Gives it: address (read-only) + requestSign().
  flare/index.html        ← a real mini-app: loads the bridge, shows the connected wallet, brokers a sign.
experiments/apps-launcher/
  host.html               ← stand-in for index.html: the Apps screen + the HOST half of the bridge.
```

| Prototype piece | In the real app it becomes… |
|---|---|
| `host.html` Apps screen | a new **`Apps` tab** + `Apps.render()` reading `apps/registry.json` (additive; ~the size of one existing tab) |
| `host.html` message handler | a `window.addEventListener('message', …)` that answers `wallet:hello` with `Wallet.addr` and routes `sign` → the **existing** `Confirm.show` + `Wallet.signAndSubmit` |
| iframe launch | same — open `app.url` in a full-screen iframe over the cockpit |
| `wallet-bridge.js` | **unchanged** — ships as a static file apps load |
| `apps/flare/…` | the Flare oracle, already written; first real app |

**Net change to the single-file core: one new tab + one message handler (~120 lines).** Everything else
(the apps, the bridge) lives under `/apps/` in its own folders. That's the hybrid we agreed: **host stays
single-file & diff-able; the app ecosystem gets real folders.**

## The bridge protocol (small on purpose)
Host ⇄ app, via `postMessage`, all messages `type:'wallet:*'`, origin-checked:
- app → host `wallet:hello` · host → app `wallet:session {address, network}`
- app → host `wallet:request {id, action:'sign', payload:{txjson,label}}` · host → app `wallet:result {id, result:{signed,txid}}`
- (optional) `action:'ledger'` for read-only public queries the host runs on the app's behalf.

`wallet-bridge.js` wraps that in: `await XRPManWallet.ready()`, `XRPManWallet.address`,
`await XRPManWallet.requestSign(tx, label)`, `XRPManWallet.onChange(cb)`.

## Security posture (the important part)
- **No seed ever crosses the bridge.** Apps get the address + a *request* channel; the host signs.
- **Origin-checked** both directions. Same-origin apps today; a host **allow-list** flips on third-party
  apps later with the *same* API — that's the only thing standing between "my apps" and "anyone's apps".
- Per-app **permissions** are the natural next layer (e.g., remember "Flare may read address", prompt the
  first time; rate-limit sign requests). Not in this prototype; noted for phase 2.
- A mini-app is sandboxed in its iframe; add `sandbox="allow-scripts allow-forms"` + a CSP when we host
  untrusted ones.

## Recommended rollout
1. **Now (this prototype):** prove the launcher + broker with same-origin apps. ✅ done here.
2. **Next:** drop the `Apps` tab + message handler into a *test build* of `index.html`, point it at
   `apps/registry.json`, ship the **Flare oracle as App #1**. Still all first-party / same-origin.
3. **Later:** per-app permissions + the allow-list → open it to **third-party apps** (the real
   "platform"). Bigger, but the API above doesn't change — only the trust checks tighten.

## Why it doesn't threaten the two-builder workflow
The host edit is tiny and self-contained (one tab + one handler), so it still reproduces as a clean diff
in the single file. Each **app** under `/apps/` can be built/owned independently (by you, me, or the other
builder) without touching the host or each other — so the lockstep single-file handoffs keep working.
