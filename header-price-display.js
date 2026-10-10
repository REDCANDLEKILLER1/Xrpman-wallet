/* Header display only. Never fetch, render, or write chart/data state. */
(() => {
  'use strict';
  const labels = ['hdrPrice', 'ckptPrice'].map(id => document.getElementById(id)).filter(Boolean);
  function sync() {
    if (document.hidden) return;
    try {
      const token = TK();
      const key = [Chart.tf, token.issuer, curCode(token.currency), Chart.pair, Chart.metric].join('|');
      let text = '—';
      if (!Chart._rendering && Chart._viewKey === key && Chart.series && Chart.lastLine) {
        const price = Chart.lastLine.options().price;
        if (Number.isFinite(price) && price > 0) {
          const unit = Chart.pair === 'USD' && Chart._xrpUsd ? 'USD' : 'XRP';
          text = 'Last ' + (Chart.metric === 'mcap' ? 'MC ' : '') + Chart.series.priceFormatter().format(price) + ' ' + unit;
        }
      }
      for (const label of labels) if (label.textContent !== text) label.textContent = text;
    } catch (_) { /* Leave the existing display intact if the chart is unavailable. */ }
  }
  // Correct existing spot-header writes before the next paint. Do not change their alert logic.
  const observer = new MutationObserver(sync);
  for (const label of labels) observer.observe(label, { childList: true, characterData: true, subtree: true });
  // Canvas price updates do not generate DOM mutations. Read only; no network or chart calls.
  setInterval(sync, 250);
  document.addEventListener('visibilitychange', sync);
  sync();
})();
