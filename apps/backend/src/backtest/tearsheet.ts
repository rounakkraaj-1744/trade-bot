import type { TearSheetData } from "./types";

function escapeHtml(value: unknown): string {
  return String(value).replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!,
  );
}

export function renderTearSheet(data: TearSheetData): string {
  const values = data.equity.map((point) => point.equity);
  const low = Math.min(...values, 0);
  const high = Math.max(...values, 1);
  const span = high - low || 1;
  const points = data.equity.map(
      (point, index) =>
        `${data.equity.length > 1 ? (index / (data.equity.length - 1)) * 980 + 10 : 500},${290 - ((point.equity - low) / span) * 270}`,
    ).join(" ");
  const rows = [...data.trades].reverse().slice(0, 100).map(
      (trade) =>
        `<tr><td>${escapeHtml(trade.symbol)}</td><td>${new Date(trade.entryTime).toISOString()}</td><td>${new Date(trade.exitTime).toISOString()}</td><td>${trade.entryPrice.toFixed(6)}</td><td>${trade.exitPrice.toFixed(6)}</td><td>${trade.pnl.toFixed(2)}</td><td>${escapeHtml(trade.reason)}</td></tr>`,
    ).join("");
  const metrics = Object.entries(data.metrics).map(
      ([key, value]) =>
        `<div><span>${escapeHtml(key)}</span><strong>${typeof value === "number" ? value.toFixed(3) : escapeHtml(value)}</strong></div>`,
    ).join("");
    
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(data.title)}</title><style>body{font:15px system-ui;max-width:1200px;margin:32px auto;padding:0 18px;background:#0b1020;color:#e5e7eb}section{background:#111827;border:1px solid #263244;border-radius:12px;padding:18px;margin:18px 0}.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:14px}.metrics span{display:block;color:#9ca3af;text-transform:capitalize}.metrics strong{font-size:20px}svg{width:100%;height:320px}table{border-collapse:collapse;width:100%}td,th{padding:8px;text-align:left;border-bottom:1px solid #263244}.muted{color:#9ca3af}</style></head><body><h1>${escapeHtml(data.title)}</h1><p class="muted">Run ${escapeHtml(data.runId ?? "unsaved")} · Equal-weight buy-and-hold: ${data.buyAndHoldReturn.toFixed(2)}%</p><section class="metrics">${metrics}<div><span>Buy and hold return</span><strong>${data.buyAndHoldReturn.toFixed(2)}%</strong></div></section><section><h2>Equity curve</h2><svg viewBox="0 0 1000 320" role="img" aria-label="Backtest equity curve"><polyline points="${points}" fill="none" stroke="#38bdf8" stroke-width="2"/></svg></section><section><h2>Trades (${data.trades.length})</h2><div style="overflow:auto"><table><thead><tr><th>Market</th><th>Entry</th><th>Exit</th><th>Entry price</th><th>Exit price</th><th>Net P&amp;L</th><th>Reason</th></tr></thead><tbody>${rows}</tbody></table></div></section><p class="muted">Historical simulation only. Fee, slippage, latency and available depth assumptions may differ from actual execution.</p></body></html>`;
}
