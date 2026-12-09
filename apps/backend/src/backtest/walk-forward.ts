import type { BacktestConfig, Market } from "./types";
import { runBacktest } from "./engine";
import { calculateMetrics } from "./metrics";
import { buyAndHoldReturn } from "./benchmark";
import type {WalkForwardFold, WalkForwardReport} from "./types"

const PARAMETER_GRID = [5, 7, 9, 12].flatMap((fastEMA) => [21, 26, 34].filter((slowEMA) => fastEMA < slowEMA).flatMap((slowEMA) => [50, 55].map((rsiMin) => ({ fastEMA, slowEMA, rsiMin }))),);

function withCandles(markets: Market[], endTime: number, startTime?: number): Market[] {
  return markets.map((market) => ({
    symbol: market.symbol,
    candles15m: market.candles15m.filter(
      (candle) => candle.time < endTime && (startTime === undefined || candle.time >= startTime),
    ),
    candles1h: market.candles1h.filter((candle) => candle.time < endTime),
  }));
}

export function runWalkForward(markets: Market[], config: BacktestConfig, folds = 4): WalkForwardReport {
  const timeline = [...new Set(markets.flatMap((market) => market.candles15m.map((candle) => candle.time)))].sort(
    (a, b) => a - b,
  );

  if (folds < 1 || timeline.length < 500) 
    throw new Error("Walk-forward requires at least 500 candle timestamps");

  const testSpan = Math.floor((timeline.length * 0.4) / folds);
  const firstTestIndex = timeline.length - testSpan * folds;
  const reports: WalkForwardFold[] = [];

  for (let fold = 0; fold < folds; fold++) {
    const startIndex = firstTestIndex + fold * testSpan;
    const endIndex = Math.min(timeline.length, startIndex + testSpan);
    const testStart = timeline[startIndex];
    const testEnd = timeline[endIndex] ?? (timeline.at(-1) ?? 0) + 15 * 60_000;
    if (testStart === undefined) 
      continue;

    const training = withCandles(markets, testStart);
    let best: { fastEMA: number; slowEMA: number; rsiMin: number } | undefined;
    let bestReturn = -Infinity;
    for (const candidate of PARAMETER_GRID) {
      const result = runBacktest(training, { ...config, ...candidate });
      if (result.totalReturn > bestReturn) {
        bestReturn = result.totalReturn;
        best = candidate;
      }
    }
    if (!best) 
      continue;

    const outOfSample = markets.map((market) => ({
      symbol: market.symbol,
      candles15m: market.candles15m.filter((candle) => candle.time < testEnd),
      candles1h: market.candles1h.filter((candle) => candle.time < testEnd),
    }));
    const result = runBacktest(outOfSample, { ...config, ...best, startTime: testStart });
    const testEquity = result.equityCurve.filter((point) => point.time >= testStart);
    const metrics = calculateMetrics(config.initialCapital, result.finalEquity, result.trades, testEquity);
    reports.push({
      index: fold + 1,
      trainStart: timeline[0]!,
      testStart,
      testEnd,
      selected: best,
      trainingReturn: bestReturn,
      strategyReturn: result.totalReturn,
      buyAndHoldReturn: buyAndHoldReturn(markets, config, testStart, testEnd),
      maxDrawdown: result.maxDrawdown,
      trades: result.totalTrades,
      sharpeRatio: metrics.sharpeRatio,
      winRate: metrics.winRate,
      profitFactor: metrics.profitFactor,
    });
  }
  const totalStrategyReturn = reports.reduce((value, fold) => value * (1 + fold.strategyReturn / 100), 1) - 1;
  const totalBuyAndHoldReturn = reports.reduce((value, fold) => value * (1 + fold.buyAndHoldReturn / 100), 1) - 1;
  return {
    folds: reports,
    totalStrategyReturn: totalStrategyReturn * 100,
    totalBuyAndHoldReturn: totalBuyAndHoldReturn * 100,
  };
}

function esc(value: unknown): string {
  return String(value).replace(
    /[&<>"']/g,
    (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!,
  );
}

export function renderWalkForwardHtml(report: WalkForwardReport): string {
  const rows = report.folds.map(
      (fold) =>
        `<tr><td>${fold.index}</td><td>${new Date(fold.testStart).toISOString()}</td><td>${new Date(fold.testEnd).toISOString()}</td><td>${fold.selected.fastEMA}/${fold.selected.slowEMA}</td><td>${fold.selected.rsiMin}</td><td>${fold.trainingReturn.toFixed(2)}%</td><td>${fold.strategyReturn.toFixed(2)}%</td><td>${fold.buyAndHoldReturn.toFixed(2)}%</td><td>${fold.maxDrawdown.toFixed(2)}%</td><td>${fold.sharpeRatio.toFixed(2)}</td><td>${fold.winRate.toFixed(1)}%</td><td>${Number.isFinite(fold.profitFactor) ? fold.profitFactor.toFixed(2) : "∞"}</td><td>${fold.trades}</td></tr>`,
    ).join("");
 
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Walk-forward tear sheet</title><style>body{font:15px system-ui;max-width:1400px;margin:32px auto;padding:0 18px;background:#0b1020;color:#e5e7eb}table{border-collapse:collapse;width:100%}th,td{padding:9px;border-bottom:1px solid #334155;text-align:right}th:first-child,td:first-child{text-align:left}section{background:#111827;padding:18px;border-radius:12px;margin:18px 0}.muted{color:#9ca3af}</style></head><body><h1>Walk-forward tear sheet</h1><p class="muted">For each chronological test window, parameters were selected using only prior candles. Returns compound across test windows.</p><section><h2>Aggregate</h2><p>Strategy: <b>${esc(report.totalStrategyReturn.toFixed(2))}%</b> · Buy and hold: <b>${esc(report.totalBuyAndHoldReturn.toFixed(2))}%</b></p></section><section><div style="overflow:auto"><table><thead><tr><th>Fold</th><th>Test start</th><th>Test end</th><th>EMA</th><th>RSI min</th><th>Train return</th><th>Test return</th><th>Buy &amp; hold</th><th>Drawdown</th><th>Sharpe</th><th>Win rate</th><th>Profit factor</th><th>Trades</th></tr></thead><tbody>${rows}</tbody></table></div></section><p class="muted">Exploratory historical simulation. Costs use the configured fee, latency, and slippage model; no market impact beyond available data is implied.</p></body></html>`;
}
