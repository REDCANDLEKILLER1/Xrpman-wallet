from pathlib import Path
import re

p = Path('index.html')
s = p.read_text(encoding='utf-8')


def one(old, new, label):
    global s
    n = s.count(old)
    if n != 1:
        raise SystemExit(f'{label}: expected exactly 1 anchor, found {n}')
    s = s.replace(old, new, 1)


def exact_count(old, new, count, label):
    global s
    n = s.count(old)
    if n != count:
        raise SystemExit(f'{label}: expected {count} anchors, found {n}')
    s = s.replace(old, new)

# Version bump only; no transaction/trading/accounting logic changes.
one("const APP_VERSION = 'v2.6.43-portfolio-tax-ux';",
    "const APP_VERSION = 'v2.6.44-internal-wallet-scan';",
    'app version')

# Token dossier/header: issuer inspection stays inside XRPMan Wallet Scan.
exact_count(
    '<button class="iconbtn" style="display:inline-flex;width:18px;height:18px;font-size:.7em;vertical-align:middle" title="Explorer" onclick="UI.explorer()">↗</button>',
    '<button class="iconbtn" style="display:inline-flex;width:18px;height:18px;font-size:.7em;vertical-align:middle" title="Wallet Scan" onclick="WalletScan.open(TK().issuer)">🕵️</button>',
    1, 'compact token explorer')
exact_count(
    '<button class="iconbtn" title="Explorer" onclick="UI.explorer()">↗</button>',
    '<button class="iconbtn" title="Wallet Scan" onclick="WalletScan.open(TK().issuer)">🕵️</button>',
    1, 'token info explorer')

# Wallet Scan is the explorer: remove its own escape hatch to an external explorer.
one(
    "      <button class=\"iconbtn ws-mini\" title=\"Open in explorer\" onclick=\"window.open('https://livenet.xrpl.org/accounts/${d.addr}','_blank')\">↗</button>\n",
    '',
    'wallet scan external button')

# Legacy risk-scan transaction rows: keep the hash useful, but copy it instead of leaving XRPMan.
one(
    "       <span style=\"text-align:right;flex:0 0 auto\">${amt ? `<span style=\"font-family:'Share Tech Mono',monospace;color:${dirCol};font-size:.8em\">${out ? '-' : '+'}${this._e(amt)}</span><br>` : ''}${hash ? `<a href=\"https://livenet.xrpl.org/transactions/${hash}\" target=\"_blank\" rel=\"noopener\" class=\"note\" style=\"font-size:.64em;color:var(--neon)\">view ›</a>` : ''}</span>`);",
    "       <span style=\"text-align:right;flex:0 0 auto\">${amt ? `<span style=\"font-family:'Share Tech Mono',monospace;color:${dirCol};font-size:.8em\">${out ? '-' : '+'}${this._e(amt)}</span><br>` : ''}${hash ? `<span class=\"note\" title=\"Copy transaction hash\" style=\"font-size:.64em;color:var(--neon);cursor:pointer\" onclick=\"navigator.clipboard.writeText('${hash}');toast('Tx hash copied','ok')\">⧉ ${short(hash)}</span>` : ''}</span>`);",
    'risk transaction external link')

# NFT detail: NFT stays inside the vault; expose a copy-ID utility instead of an explorer link.
one(
    "        <button class=\"btn btn-ghost\" onclick=\"window.open('${CONFIG.explorerBase}/nft/${x.id}','_blank')\">Explorer ↗</button>",
    "        <button class=\"btn btn-ghost\" onclick=\"navigator.clipboard.writeText('${x.id}');toast('NFT ID copied','ok')\">⧉ Copy NFT ID</button>",
    'nft explorer button')

# Orders/trade tape: tapping a trade opens the maker dossier in Wallet Scan.
one(
    "    return `<div class=\"txrow\" onclick=\"window.open('${CONFIG.explorerBase}/transactions/${t.hash}','_blank')\">",
    "    return `<div class=\"txrow\" title=\"Open trader in Wallet Scan\" onclick=\"WalletScan.open('${t.maker}')\">",
    'orders row external link')

# Portfolio transaction history: route each row to the most relevant wallet dossier.
old_pf = """      rows.push('<a class=\"pf-tx\" href=\"https://xrpscan.com/tx/' + hash + '\" target=\"_blank\" rel=\"noopener\">'
        + '<span class=\"pf-tx-t ' + cat + '\">' + this._esc(tx.TransactionType || '?') + '</span>'
        + '<span class=\"pf-tx-d\">' + date + '</span>'
        + '<span class=\"pf-tx-h\">' + (ok ? '' : '⚠ ') + short(hash) + ' ↗</span></a>');"""
new_pf = """      const scanAddr = (tx.Account === Wallet.addr && tx.Destination && WalletScan._valid(tx.Destination))
        ? tx.Destination
        : (WalletScan._valid(tx.Account) ? tx.Account : (WalletScan._valid(Wallet.addr) ? Wallet.addr : ''));
      rows.push('<div class=\"pf-tx\"' + (scanAddr ? ' title=\"Open wallet in Wallet Scan\" onclick=\"WalletScan.open(\\\'' + scanAddr + '\\\')\"' : '') + '>'
        + '<span class=\"pf-tx-t ' + cat + '\">' + this._esc(tx.TransactionType || '?') + '</span>'
        + '<span class=\"pf-tx-d\">' + date + '</span>'
        + '<span class=\"pf-tx-h\">' + (ok ? '' : '⚠ ') + short(hash) + (scanAddr ? ' 🕵️' : '') + '</span></div>');"""
one(old_pf, new_pf, 'portfolio XRPScan link')

# Any surviving call to the old helper becomes internal by definition.
one(
    "  explorer() { window.open(CONFIG.explorerBase + '/accounts/' + TK().issuer, '_blank'); },",
    "  explorer() { WalletScan.open(TK().issuer); },",
    'UI explorer helper')

# Update visible assistant guidance that still advertised an external explorer.
old_copy = 'On-ledger history, Commander. Tap a row to open the explorer.'
new_copy = 'On-ledger history, Commander. Tap a trader to open Wallet Scan.'
if s.count(old_copy) < 1:
    raise SystemExit('assistant explorer copy: source phrase missing')
s = s.replace(old_copy, new_copy)

# Add explicit translations for the new guidance/copy labels without disturbing older dictionaries.
insert = """
// v2.6.44 — keep ledger exploration inside XRPMan
Object.assign(I18N.dict.fr, {
  "On-ledger history, Commander. Tap a trader to open Wallet Scan.": "Historique on-ledger, Commandant. Touchez un trader pour ouvrir le Scan de portefeuille.",
  "Wallet Scan": "Scan de portefeuille",
  "⧉ Copy NFT ID": "⧉ Copier l’ID NFT"
});
Object.assign(I18N.dict.es, {
  "On-ledger history, Commander. Tap a trader to open Wallet Scan.": "Historial on-ledger, Comandante. Toca un trader para abrir el Escaneo de cartera.",
  "Wallet Scan": "Escaneo de cartera",
  "⧉ Copy NFT ID": "⧉ Copiar ID NFT"
});
Object.assign(I18N.dict.ja, {
  "On-ledger history, Commander. Tap a trader to open Wallet Scan.": "オンレジャー履歴です、Commander。トレーダーをタップするとウォレットスキャンが開きます。",
  "Wallet Scan": "ウォレットスキャン",
  "⧉ Copy NFT ID": "⧉ NFT IDをコピー"
});
"""
one('\n</script>\n</body>\n</html>', insert + '\n</script>\n</body>\n</html>', 'translation insertion')

# Safety: user-visible ledger-explorer exits must be gone. Internal explorerBase config may remain.
for forbidden in [
    'https://xrpscan.com/tx/',
    'title="Open in explorer"',
    'href="https://livenet.xrpl.org/transactions/',
    "window.open('${CONFIG.explorerBase}/nft/",
    "window.open('${CONFIG.explorerBase}/transactions/",
    'onclick="UI.explorer()"',
]:
    if forbidden in s:
        raise SystemExit(f'user-visible explorer escape remains: {forbidden}')

# Intentional external flows must remain.
if "window.open(url, '_blank');" not in s:
    raise SystemExit('Xaman external signing flow unexpectedly changed')
if 'id="soc_x" target="_blank"' not in s:
    raise SystemExit('social links unexpectedly changed')

p.write_text(s, encoding='utf-8')
print('Internal Wallet Scan navigation patch applied')
