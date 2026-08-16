from pathlib import Path
import json
import re

p = Path('index.html')
s = p.read_text(encoding='utf-8')


def one(old, new, label):
    global s
    n = s.count(old)
    if n != 1:
        raise SystemExit(f'{label}: expected exactly 1 anchor, found {n}')
    s = s.replace(old, new, 1)


def sub1(pattern, repl, label):
    global s
    s2, n = re.subn(pattern, repl, s, count=1, flags=re.M)
    if n != 1:
        raise SystemExit(f'{label}: expected exactly 1 match, found {n}')
    s = s2


one("const APP_VERSION = 'v2.6.42-tour-fix';",
    "const APP_VERSION = 'v2.6.43-portfolio-tax-ux';",
    'app version')
sub1(r'^(\s*)VERSION:\s*4,\s*//[^\n]*$',
     r'\1VERSION: 5,            // v5: portfolio/tax-export clarity + current slippage semantics + Orders coverage',
     'coach version')

one('title="Open your full portfolio — PnL, cost basis, activity, tracked wallets & tax export"',
    'title="Open Portfolio — holdings, P&L, transaction history, spreadsheet/PDF tax exports"',
    'portfolio wallet title')
one('<span class="pf-open-s" data-i18n="PnL · cost basis · transactions & tax">PnL · cost basis · transactions & tax</span>',
    '<span class="pf-open-s" data-i18n="Holdings · P&amp;L · spreadsheet &amp; tax exports">Holdings · P&amp;L · spreadsheet &amp; tax exports</span>',
    'portfolio wallet subtitle')

one('    <div class="pf-alloc" id="pfAlloc"></div>', '''    <div class="pf-alloc" id="pfAlloc"></div>
    <div class="card" id="pfStartHere" style="margin-top:10px;border-color:rgba(0,255,0,.35)">
      <h3 style="margin:0 0 6px" data-i18n="Your portfolio, in plain English">Your portfolio, in plain English</h3>
      <p class="note" style="margin:0 0 10px" data-i18n="See what your wallets are worth now, what you paid, what is up or down, and download records you can use when preparing taxes.">See what your wallets are worth now, what you paid, what is up or down, and download records you can use when preparing taxes.</p>
      <button class="btn btn-neon" style="margin:0" onclick="document.getElementById('pfReportsCard')?.scrollIntoView({behavior:'smooth',block:'start'})" data-i18n="🧾 Open Tax &amp; Export Center">🧾 Open Tax &amp; Export Center</button>
      <p class="note" style="margin:7px 0 0;text-align:center;opacity:.78" data-i18n="Spreadsheet CSV · Printable PDF · TXT records">Spreadsheet CSV · Printable PDF · TXT records</p>
    </div>''', 'portfolio start-here')

one('  <div class="card" id="pfReportsCard">', '''  <div class="card" id="pfExplainCard">
    <details>
      <summary style="cursor:pointer;font-weight:800" data-i18n="❔ What do these numbers mean?">❔ What do these numbers mean?</summary>
      <div class="note" style="margin-top:10px;line-height:1.55">
        <div data-i18n="Portfolio value = what your XRP and tokens are worth at current market prices.">Portfolio value = what your XRP and tokens are worth at current market prices.</div>
        <div style="margin-top:6px" data-i18n="Cost basis = the app's estimate of what you paid, reconstructed from scanned on-ledger swaps.">Cost basis = the app's estimate of what you paid, reconstructed from scanned on-ledger swaps.</div>
        <div style="margin-top:6px" data-i18n="Unrealized P&amp;L = gain or loss on tokens you still hold. Realized P&amp;L = gain or loss on tokens you sold in the report period.">Unrealized P&amp;L = gain or loss on tokens you still hold. Realized P&amp;L = gain or loss on tokens you sold in the report period.</div>
        <div style="margin-top:6px" data-i18n="Combined total = your connected wallet plus any saved watch-only wallets.">Combined total = your connected wallet plus any saved watch-only wallets.</div>
      </div>
    </details>
  </div>

  <div class="card" id="pfReportsCard">''', 'portfolio definitions')

one('<h3 style="margin:0 0 8px">🧾 <span data-i18n="Reports &amp; Exports">Reports &amp; Exports</span></h3>',
    '<h3 style="margin:0 0 6px">🧾 <span data-i18n="Tax &amp; Export Center">Tax &amp; Export Center</span></h3>\n    <p class="note" style="margin:0 0 12px" data-i18n="Download records for your own files or tax preparation. CSV opens as a spreadsheet in Excel, Google Sheets and similar apps.">Download records for your own files or tax preparation. CSV opens as a spreadsheet in Excel, Google Sheets and similar apps.</p>',
    'reports heading')
one('<span class="pf-export-lbl" data-i18n="Current holdings — every wallet, for taxes">Current holdings — every wallet, for taxes</span>',
    '<span class="pf-export-lbl" data-i18n="1 · Current holdings snapshot">1 · Current holdings snapshot</span>\n      <p class="note" style="margin:0 0 9px;opacity:.82" data-i18n="Every connected + saved watch-only wallet, with current balances and XRP/USD values. Useful as a year-end or accountant snapshot.">Every connected + saved watch-only wallet, with current balances and XRP/USD values. Useful as a year-end or accountant snapshot.</p>',
    'holdings label')
one('<button class="btn btn-ghost" onclick="Portfolio.exportTax(\'csv\')" title="Spreadsheet-ready CSV">⬇ CSV</button>',
    '<button class="btn btn-ghost" onclick="Portfolio.exportTax(\'csv\')" title="Spreadsheet-ready CSV" data-i18n="⬇ Spreadsheet CSV">⬇ Spreadsheet CSV</button>',
    'holdings csv')
one('<span class="pf-export-lbl" data-i18n="All transactions — every type">All transactions — every type</span>',
    '<span class="pf-export-lbl" data-i18n="2 · Full transaction history">2 · Full transaction history</span>',
    'tx history label')
one('<button class="btn btn-ghost" onclick="Portfolio.exportAllTx(\'csv\')" title="Spreadsheet-ready CSV">⬇ CSV</button>',
    '<button class="btn btn-ghost" onclick="Portfolio.exportAllTx(\'csv\')" title="Spreadsheet-ready CSV" data-i18n="⬇ Spreadsheet CSV">⬇ Spreadsheet CSV</button>',
    'tx csv')
one('<span class="pf-export-lbl" data-i18n="Transaction P&amp;L report">Transaction P&amp;L report</span>',
    '<span class="pf-export-lbl" data-i18n="3 · Tax P&amp;L report">3 · Tax P&amp;L report</span>',
    'pnl label')
one('<p class="note" style="margin:0 0 9px;opacity:.82" data-i18n="Realized &amp; unrealized P&amp;L per token for one wallet over a date range — export CSV/PDF for taxes. Pick a saved wallet or paste an address.">Realized &amp; unrealized P&amp;L per token for one wallet over a date range — export CSV/PDF for taxes. Pick a saved wallet or paste an address.</p>',
    '<p class="note" style="margin:0 0 9px;opacity:.82" data-i18n="Pick one wallet and a date range. Realized = gain/loss on tokens sold. Unrealized = gain/loss on tokens still held.">Pick one wallet and a date range. Realized = gain/loss on tokens sold. Unrealized = gain/loss on tokens still held.</p>',
    'pnl helper')
one('      <div id="plResult" style="margin-top:10px"></div>\n    </div>\n  </div>', '''      <div id="plResult" style="margin-top:10px"></div>
      <p class="note" style="margin:12px 0 0;opacity:.72" data-i18n="Records helper only — not tax advice. Cost basis and P&amp;L are reconstructed from scanned on-ledger history. Review any scan-depth warning and verify exports before filing.">Records helper only — not tax advice. Cost basis and P&amp;L are reconstructed from scanned on-ledger history. Review any scan-depth warning and verify exports before filing.</p>
    </div>
  </div>''', 'tax disclaimer')

one("    { tab: 'wallet', sel: '#walletConnectCard', title: '1 · Connect your wallet', body: 'Start here. Tap <b>Connect Xaman</b> (recommended — your keys stay in your wallet), bring your own seed, or watch any address read-only. With a PIN set, seed wallets are <b>saved encrypted on this device</b> — use <b>🗂 Wallets</b> to switch between them, scan or remove them. Nothing signs without your approval.' },",
    "    { tab: 'wallet', sel: '#walletConnectCard', title: '1 · Connect your wallet', body: 'Start here. Connect <b>Xaman</b> (recommended), <b>create a new XRPL wallet</b> including a vanity address, bring your own seed / phrase / secret numbers, or watch any address read-only. With a PIN, saved seed wallets are encrypted on this device; Face ID / fingerprint can unlock the app. Nothing signs without your approval.' },",
    'coach wallet')
one("    { tab: 'wallet', sel: '#sendBtn', title: 'Send, Receive & Address Book', body: '<b>💸 Send</b> XRP or any token (add a destination tag, a memo, or send it as a Check), <b>📲 Receive</b> shows your address + a QR to scan, and the <b>📇 Address Book</b> saves people by name. Tap <b>🔎 Risk scan</b> on any address to read its on-ledger history and flag red flags. Anything sent <b>to</b> you — NFTs, Checks — lands in your <b>📥 Inbox</b> to claim.' },",
    "    { tab: 'wallet', sel: '#sendBtn', title: 'Send, Receive & Address Book', body: '<b>💸 Send</b> XRP or tokens with a destination tag / memo, or send a <b>Check</b>. <b>📲 Receive</b> gives you an address + QR. The <b>📇 Address Book</b> saves people by name and <b>🔎 Risk scan</b> reads on-ledger history. Incoming <b>NFT offers, Checks and claimable Escrows</b> show in your <b>📥 Inbox</b> — nothing moves without your approval.' },",
    'coach send')
one("    { tab: 'wallet', sel: '#portfolioTotalWrap', title: 'Your Portfolio', body: 'Tap the big <b>Portfolio</b> button for your whole-account tracker: combined holdings, PnL &amp; cost basis, a 12-month activity heatmap and full history. <b>👛 My Wallets</b> saves &amp; names any address (watch-only) to fold into your total, and <b>🧾 Reports &amp; Exports</b> hands you CSV / TXT / PDF for taxes plus per-wallet P&L reports.' },",
    "    { tab: 'wallet', sel: '#portfolioTotalWrap', title: 'Portfolio & tax records', body: 'Tap <b>Portfolio</b> to see combined wallet value, cost basis, P&amp;L, activity and history. For records, open the <b>🧾 Tax &amp; Export Center</b>: <b>CSV is a spreadsheet</b> for Excel / Google Sheets, <b>PDF</b> is printable/shareable, and <b>TXT</b> is plain text. The P&amp;L report lets you choose a wallet and date range.' },",
    'coach portfolio')
one("    { tab: 'trades', sel: '#slipChips', title: 'Max slippage + ⚡ Degen', body: 'Set your <b>Max slippage</b> here — it is a <b>ceiling</b>: orders try 0% first and step up only as far as needed, never above it. Flip <b>⚡ DEGEN</b> to fire orders instantly with no confirmations (just a spinner) — still capped by that ceiling.' },",
    "    { tab: 'trades', sel: '#slipChips', title: 'Max slippage + ⚡ Degen', body: '<b>Max slippage</b> is a hard ceiling anchored to the quote you saw. For market trades, the full <b>YOU PAY</b> amount must execute inside that cap or the attempt fails / retries — no quiet partial spend. <b>⚡ DEGEN</b> removes the app\\'s confirmation sheet; Xaman approvals still appear and the slippage guardrail stays on.' },",
    'coach slippage')

pool = "    { tab: 'amm', sel: '#poolsSeg', title: '5 · Liquidity Pools', body: 'See <b>your LP positions</b>, let the app <b>find pools</b> for tokens you hold, and deposit / withdraw / fee-vote — all signed by you.' },"
orders = "    { tab: 'tx', sel: '#txTabs', title: '6 · Orders & activity', body: 'The <b>Orders</b> tab is your ledger activity desk: <b>All Trades, My Trades, Traders, Holders</b> and <b>Limit Orders</b>. Use it to review market activity and find resting limit orders from one place.' },"
one(pool, pool + '\n' + orders, 'coach orders')
one("    { tab: 'wallet', sel: '#menuBtn', title: '6 · The menu', body: 'Everything else lives here: the full <b>Owner’s Manual</b>, the <b>Chart Guide</b>, <b>this tutorial</b> any time, <b>App Lock</b> (set a PIN and optionally <b>Face ID / fingerprint</b> unlock), and <b>Contact Support</b> to reach a human.' },",
    "    { tab: 'wallet', sel: '#menuBtn', title: '7 · The menu', body: 'Everything else lives here: the full <b>Owner’s Manual</b>, the <b>Chart Guide</b>, <b>this tutorial</b> any time, <b>App Lock</b> (set a PIN and optionally <b>Face ID / fingerprint</b> unlock), and <b>Contact Support</b> to reach a human.' },",
    'coach menu')
one("    { center: true, title: 'You’re ready 🚀', body: 'That’s the deck — including <b>limit orders</b> and the <b>⊞ grid bot</b>. Replay anytime from <b>☰ → Interactive Tutorial</b>, and read the <b>📖 Owner’s Manual</b> for the deep dive. Now go make some moves, Commander.' }",
    "    { center: true, title: 'You’re ready 🚀', body: 'That’s the deck — wallets, NFTs, trading, pools, orders, <b>Portfolio</b> and the <b>Tax &amp; Export Center</b>. Replay anytime from <b>☰ → Interactive Tutorial</b>, and use the <b>📖 Owner’s Manual</b> for the deep dive.' }",
    'coach end')

# Add translations for new user-facing labels and tutorial copy.
common = {
    'Holdings · P&L · spreadsheet & tax exports': {
        'fr': 'Avoirs · P&L · tableur & exports fiscaux',
        'es': 'Tenencias · P&L · hoja de cálculo y exportación fiscal',
        'ja': '保有資産・P&L・表計算 & 税務エクスポート'},
    'Your portfolio, in plain English': {'fr':'Votre portefeuille, simplement','es':'Tu cartera, explicado fácil','ja':'ポートフォリオをわかりやすく'},
    'See what your wallets are worth now, what you paid, what is up or down, and download records you can use when preparing taxes.': {'fr':'Voyez la valeur actuelle de vos portefeuilles, ce que vous avez payé, ce qui monte ou baisse, et téléchargez des relevés utiles pour préparer vos impôts.','es':'Mira cuánto valen ahora tus carteras, cuánto pagaste, qué sube o baja y descarga registros útiles para preparar impuestos.','ja':'現在価値、支払額、損益を確認し、税務準備に使える記録をダウンロードできます。'},
    '🧾 Open Tax & Export Center': {'fr':'🧾 Ouvrir le centre fiscal & export','es':'🧾 Abrir centro fiscal y exportación','ja':'🧾 税務 & エクスポートセンターを開く'},
    'Spreadsheet CSV · Printable PDF · TXT records': {'fr':'Tableur CSV · PDF imprimable · relevés TXT','es':'Hoja CSV · PDF imprimible · registros TXT','ja':'表計算CSV・印刷用PDF・TXT記録'},
    '❔ What do these numbers mean?': {'fr':'❔ Que signifient ces chiffres ?','es':'❔ ¿Qué significan estos números?','ja':'❔ この数字は何を意味する？'},
    'Portfolio value = what your XRP and tokens are worth at current market prices.': {'fr':'Valeur du portefeuille = valeur de vos XRP et jetons aux prix actuels du marché.','es':'Valor de cartera = lo que valen tus XRP y tokens a precios actuales de mercado.','ja':'ポートフォリオ価値 = XRPとトークンを現在の市場価格で評価した金額です。'},
    "Cost basis = the app's estimate of what you paid, reconstructed from scanned on-ledger swaps.": {'fr':'Prix de revient = estimation de ce que vous avez payé, reconstruite à partir des swaps on-ledger analysés.','es':'Coste base = estimación de lo que pagaste, reconstruida desde swaps on-ledger escaneados.','ja':'取得原価 = スキャンしたオンレジャースワップから再構築した支払額の推定値です。'},
    'Unrealized P&L = gain or loss on tokens you still hold. Realized P&L = gain or loss on tokens you sold in the report period.': {'fr':'P&L latent = gain/perte sur les jetons détenus. P&L réalisé = gain/perte sur les jetons vendus pendant la période.','es':'P&L no realizado = ganancia/pérdida de tokens que aún tienes. P&L realizado = ganancia/pérdida de tokens vendidos.','ja':'含みP&L = 保有中トークンの損益。実現P&L = 期間中に売却したトークンの損益です。'},
    'Combined total = your connected wallet plus any saved watch-only wallets.': {'fr':'Total combiné = portefeuille connecté + portefeuilles enregistrés en lecture seule.','es':'Total combinado = cartera conectada + carteras guardadas de solo lectura.','ja':'合算合計 = 接続中ウォレット + 保存済みウォッチ専用ウォレットです。'},
    'Tax & Export Center': {'fr':'Centre fiscal & export','es':'Centro fiscal y exportación','ja':'税務 & エクスポートセンター'},
    'Download records for your own files or tax preparation. CSV opens as a spreadsheet in Excel, Google Sheets and similar apps.': {'fr':'Téléchargez des relevés pour vos archives ou la préparation fiscale. Le CSV s’ouvre comme un tableur dans Excel, Google Sheets et les applications similaires.','es':'Descarga registros para tus archivos o preparación fiscal. El CSV se abre como hoja de cálculo en Excel, Google Sheets y apps similares.','ja':'自分の記録や税務準備用にダウンロードできます。CSVはExcel、Google Sheetsなどで表計算として開けます。'},
    '1 · Current holdings snapshot': {'fr':'1 · Instantané des avoirs actuels','es':'1 · Instantánea de tenencias actuales','ja':'1 · 現在の保有資産スナップショット'},
    'Every connected + saved watch-only wallet, with current balances and XRP/USD values. Useful as a year-end or accountant snapshot.': {'fr':'Chaque portefeuille connecté + enregistré en lecture seule, avec soldes actuels et valeurs XRP/USD.','es':'Cada cartera conectada + guardada de solo lectura, con saldos actuales y valores XRP/USD.','ja':'接続中 + 保存済みウォッチ専用の全ウォレットについて、現在残高とXRP/USD評価額を出力します。'},
    '⬇ Spreadsheet CSV': {'fr':'⬇ Tableur CSV','es':'⬇ Hoja CSV','ja':'⬇ 表計算CSV'},
    '2 · Full transaction history': {'fr':'2 · Historique complet des transactions','es':'2 · Historial completo de transacciones','ja':'2 · 全トランザクション履歴'},
    '3 · Tax P&L report': {'fr':'3 · Rapport P&L fiscal','es':'3 · Informe P&L fiscal','ja':'3 · 税務用P&Lレポート'},
    'Pick one wallet and a date range. Realized = gain/loss on tokens sold. Unrealized = gain/loss on tokens still held.': {'fr':'Choisissez un portefeuille et une période. Réalisé = jetons vendus ; latent = jetons encore détenus.','es':'Elige una cartera y un rango. Realizado = tokens vendidos; no realizado = tokens que aún tienes.','ja':'ウォレットと期間を選択します。実現 = 売却済み、含み = 保有中トークンの損益です。'},
    'Records helper only — not tax advice. Cost basis and P&L are reconstructed from scanned on-ledger history. Review any scan-depth warning and verify exports before filing.': {'fr':'Outil de relevés uniquement — pas un conseil fiscal. Vérifiez les avertissements de profondeur et les exports avant déclaration.','es':'Solo ayuda para registros — no es asesoramiento fiscal. Verifica avisos de profundidad y exportaciones antes de declarar.','ja':'記録作成の補助であり税務アドバイスではありません。申告前にスキャン範囲の警告と出力内容を確認してください。'},
    'Portfolio & tax records': {'fr':'Portefeuille & relevés fiscaux','es':'Cartera y registros fiscales','ja':'ポートフォリオ & 税務記録'},
    '6 · Orders & activity': {'fr':'6 · Ordres & activité','es':'6 · Órdenes y actividad','ja':'6 · 注文 & アクティビティ'},
    '7 · The menu': {'fr':'7 · Le menu','es':'7 · El menú','ja':'7 · メニュー'}
}

# Tutorial body translations. Keep them concise enough for the mobile coach card.
tutorial = {
    "Start here. Connect <b>Xaman</b> (recommended), <b>create a new XRPL wallet</b> including a vanity address, bring your own seed / phrase / secret numbers, or watch any address read-only. With a PIN, saved seed wallets are encrypted on this device; Face ID / fingerprint can unlock the app. Nothing signs without your approval.": {
        'fr':'Connectez <b>Xaman</b>, créez un portefeuille XRPL (adresse personnalisée possible), importez seed/phrase/numéros secrets ou observez une adresse. PIN chiffre les wallets enregistrés ; Face ID/empreinte peut déverrouiller.','es':'Conecta <b>Xaman</b>, crea una cartera XRPL (dirección personalizada), importa seed/frase/números secretos o mira una dirección. PIN cifra lo guardado; Face ID/huella puede desbloquear.','ja':'<b>Xaman</b>接続、新規XRPLウォレット作成（バニティ対応）、seed/phrase/秘密番号の読込、ウォッチ専用表示ができます。PINで保存内容を暗号化できます。'},
    "<b>💸 Send</b> XRP or tokens with a destination tag / memo, or send a <b>Check</b>. <b>📲 Receive</b> gives you an address + QR. The <b>📇 Address Book</b> saves people by name and <b>🔎 Risk scan</b> reads on-ledger history. Incoming <b>NFT offers, Checks and claimable Escrows</b> show in your <b>📥 Inbox</b> — nothing moves without your approval.": {
        'fr':'Envoyez XRP/jetons avec tag ou mémo, ou un <b>Check</b>. Recevoir donne adresse + QR. Carnet d’adresses + scan de risque. NFT, Checks et Escrows réclamables arrivent dans la boîte de réception.','es':'Envía XRP/tokens con tag o memo, o un <b>Check</b>. Recibir da dirección + QR. Agenda + escaneo de riesgo. NFT, Checks y Escrows reclamables llegan a la bandeja.','ja':'XRP/トークン送金、tag/memo、Check、受取QR、アドレス帳、リスクスキャンに対応。NFT・Check・請求可能Escrowは受信箱に表示されます。'},
    "Tap <b>Portfolio</b> to see combined wallet value, cost basis, P&amp;L, activity and history. For records, open the <b>🧾 Tax &amp; Export Center</b>: <b>CSV is a spreadsheet</b> for Excel / Google Sheets, <b>PDF</b> is printable/shareable, and <b>TXT</b> is plain text. The P&amp;L report lets you choose a wallet and date range.": {
        'fr':'<b>Portefeuille</b> montre valeur combinée, prix de revient, P&amp;L et historique. Le <b>CSV est un tableur</b> pour Excel/Google Sheets ; PDF est imprimable et TXT est du texte.','es':'<b>Cartera</b> muestra valor combinado, coste base, P&amp;L e historial. <b>CSV es una hoja</b> para Excel/Google Sheets; PDF es imprimible y TXT es texto.','ja':'<b>ポートフォリオ</b>で合算価値、取得原価、P&amp;L、履歴を確認。<b>CSVはExcel/Google Sheets用の表計算</b>、PDFは印刷・共有、TXTはテキストです。'},
    "<b>Max slippage</b> is a hard ceiling anchored to the quote you saw. For market trades, the full <b>YOU PAY</b> amount must execute inside that cap or the attempt fails / retries — no quiet partial spend. <b>⚡ DEGEN</b> removes the app's confirmation sheet; Xaman approvals still appear and the slippage guardrail stays on.": {
        'fr':'Le <b>slippage max</b> est un plafond strict ancré au devis affiché. Tout <b>YOU PAY</b> doit s’exécuter sous ce plafond ou échouer/réessayer. DEGEN retire la confirmation interne ; Xaman et la protection restent.','es':'El <b>slippage máximo</b> es un techo estricto anclado a la cotización. Todo <b>YOU PAY</b> debe ejecutarse dentro del límite o falla/reintenta. DEGEN quita la confirmación interna; Xaman y el límite siguen.','ja':'<b>最大スリッページ</b>は表示見積もりに固定された上限です。成行では<b>YOU PAY</b>全額が上限内で約定しなければ失敗/再試行します。DEGENでもXaman承認と保護は残ります。'},
    "The <b>Orders</b> tab is your ledger activity desk: <b>All Trades, My Trades, Traders, Holders</b> and <b>Limit Orders</b>. Use it to review market activity and find resting limit orders from one place.": {
        'fr':'L’onglet <b>Ordres</b> regroupe Tous les trades, Mes trades, Traders, Holders et Ordres limites.','es':'La pestaña <b>Órdenes</b> reúne Todos los trades, Mis trades, Traders, Holders y Órdenes límite.','ja':'<b>注文</b>タブで全取引、マイ取引、トレーダー、ホルダー、指値注文をまとめて確認できます。'},
    "That’s the deck — wallets, NFTs, trading, pools, orders, <b>Portfolio</b> and the <b>Tax &amp; Export Center</b>. Replay anytime from <b>☰ → Interactive Tutorial</b>, and use the <b>📖 Owner’s Manual</b> for the deep dive.": {
        'fr':'Voilà le poste — wallets, NFT, trading, pools, ordres, <b>Portefeuille</b> et <b>Centre fiscal & export</b>. Rejouez depuis le menu.','es':'Ese es el panel — carteras, NFT, trading, pools, órdenes, <b>Cartera</b> y <b>Centro fiscal y exportación</b>. Repite desde el menú.','ja':'以上です — ウォレット、NFT、取引、プール、注文、<b>ポートフォリオ</b>、<b>税務 & エクスポートセンター</b>。メニューから再生できます。'}
}

maps = {'fr':{}, 'es':{}, 'ja':{}}
for key, vals in common.items():
    for lang in maps:
        maps[lang][key] = vals[lang]
for key, vals in tutorial.items():
    for lang in maps:
        maps[lang][key] = vals[lang]

block = '\n// v2.6.43 — Portfolio/tax UX + tutorial translations\n'
for lang in ('fr','es','ja'):
    block += f"Object.assign(I18N.dict.{lang}, {json.dumps(maps[lang], ensure_ascii=False)});\n"
pos = s.rfind('</script>')
if pos < 0:
    raise SystemExit('closing script tag not found')
s = s[:pos] + block + s[pos:]

required = [
    "v2.6.43-portfolio-tax-ux",
    "VERSION: 5",
    'id="pfStartHere"',
    'id="pfExplainCard"',
    'Tax &amp; Export Center',
    '⬇ Spreadsheet CSV',
    "tab: 'tx', sel: '#txTabs'",
    'no quiet partial spend'
]
for needle in required:
    if needle not in s:
        raise SystemExit(f'missing marker: {needle}')
if "orders try 0% first and step up only as far as needed" in s:
    raise SystemExit('stale tutorial slippage copy remains')
if s.count('id="pfStartHere"') != 1 or s.count('id="pfExplainCard"') != 1:
    raise SystemExit('portfolio helper IDs not unique')

p.write_text(s, encoding='utf-8')
print('Portfolio/tax UX patch applied')
