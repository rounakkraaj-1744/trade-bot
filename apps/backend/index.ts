import { downloadHistory, loadCandles } from "./src/exchange/coindcx.js";
import { runBacktest } from "./src/backtest/engine.js";
import { buyAndHoldReturn } from "./src/backtest/benchmark.js";
import { calculateMetrics } from "./src/backtest/metrics.js";
import { renderTearSheet } from "./src/backtest/tearsheet.js";
import { renderWalkForwardHtml, runWalkForward } from "./src/backtest/walk-forward.js";
import { saveBacktest } from "./src/persistence/repositories.js";
import { db } from "./src/persistence/db.js";
import { randomUUID } from "node:crypto";
import { runPaperTradingLoop } from "./src/paper/loop.js";
import { config, validateConfig } from "./src/config/index.js";

const symbols = [...new Set(config.pairs.map((pair) => pair.toUpperCase()))];
const supportedSymbols = new Set([
  "BTCINR",
  "ETHINR",
  "BTCUSDT",
  "ETHUSDT",
  "SOLUSDT",
  "XRPUSDT",
  "BNBUSDT",
  "AVAXUSDT",
  "LINKUSDT",
]);

function makeBacktestConfig() {
  return {
    initialCapital: config.capital,
    riskPerTrade: config.riskPerTrade,
    maxPositionPercent: config.maxPositionPercent,
    stopLossPercent: config.stopLossPercent,
    takeProfitPercent: config.takeProfitPercent,
    feePercent: config.feePercent,
    slippagePercent: config.slippagePercent,
    latencyMs: config.simulatedLatencyMs,
    latencySlippagePerSecond: config.latencySlippagePerSecond,
    maxBookParticipation: config.maxBookParticipation,
    dailyLossLimit: config.dailyLossLimit,
    maxConcurrentPositions: config.maxConcurrentPositions,
    fastEMA: config.fastEMA,
    slowEMA: config.slowEMA,
    rsiPeriod: config.rsiPeriod,
    rsiMin: config.rsiMin,
    rsiMax: config.rsiMax,
  };
}

function loadConfiguredMarkets() {
  return symbols.map((symbol) => ({
    symbol,
    candles15m: loadCandles(symbol, "15m"),
    candles1h: loadCandles(symbol, "1h"),
  }));
}

async function main() {
  const command = process.argv[2] ?? "paper";
  validateConfig();

  if (command === "paper") {
    await runPaperTradingLoop();
    return;
  }

  if (symbols.some((symbol) => !supportedSymbols.has(symbol))) {
    throw new Error("Unsupported candle/backtest symbol");
  }
  const typedSymbols = symbols as Array<keyof typeof import("./src/exchange/coindcx.js").MARKETS>;

  if (command === "download") {
    const daysArg = process.argv.indexOf("--days");
    const days = daysArg >= 0 ? Number(process.argv[daysArg + 1]) : config.historicalDays;

    if (!Number.isInteger(days) || days < 1 || days > 365) {
      throw new Error("Days must be between 1 and 365");
    }

    const to = Date.now();
    const from = to - days * 86400_000;

    for (const symbol of typedSymbols) {
      await downloadHistory(symbol, "15m", from, to);
      await downloadHistory(symbol, "1h", from, to);
    }

    return;
  }

  if (command === "walk-forward") {
    const markets = loadConfiguredMarkets();
    const report = runWalkForward(markets, makeBacktestConfig());
    console.table(
      report.folds.map((fold) => ({
        ...fold,
        testStart: new Date(fold.testStart).toISOString(),
        testEnd: new Date(fold.testEnd).toISOString(),
      })),
    );
    console.log("Compounded strategy return:", report.totalStrategyReturn.toFixed(2) + "%");
    console.log("Compounded buy-and-hold return:", report.totalBuyAndHoldReturn.toFixed(2) + "%");
    const output = process.argv[3] ?? "walk-forward.html";
    await Bun.write(output, renderWalkForwardHtml(report));
    console.log("Walk-forward tear sheet:", output);
    return;
  }

  if (command === "tearsheet") {
    const output = process.argv[3] ?? "tearsheet.html";
    const run = db
      .prepare(
        "SELECT id,initial_capital,final_equity,total_return,max_drawdown,total_trades,config_json FROM backtest_runs WHERE status='COMPLETED' ORDER BY started_at DESC LIMIT 1",
      )
      .get() as {
      id: string;
      initial_capital: number;
      final_equity: number;
      total_return: number;
      max_drawdown: number;
      total_trades: number;
      config_json: string;
    } | null;
    if (!run) throw new Error("No completed backtest is stored; run backtest first");
    const stats = db
      .prepare("SELECT sharpe_ratio,win_rate,profit_factor FROM backtest_metrics WHERE run_id=?")
      .get(run.id) as { sharpe_ratio: number; win_rate: number; profit_factor: number } | null;
    const rows = db
      .prepare(
        "SELECT symbol,entry_time,exit_time,entry_price,exit_price,quantity,pnl,exit_reason FROM trades WHERE run_id=? ORDER BY entry_time",
      )
      .all(run.id) as Array<{
      symbol: string;
      entry_time: number;
      exit_time: number;
      entry_price: number;
      exit_price: number;
      quantity: number;
      pnl: number;
      exit_reason: string;
    }>;
    const equity = db
      .prepare("SELECT timestamp AS time,equity FROM portfolio_snapshots WHERE run_id=? ORDER BY timestamp")
      .all(run.id) as Array<{ time: number; equity: number }>;
    const storedConfig = JSON.parse(run.config_json) as ReturnType<typeof makeBacktestConfig> & { symbols?: string[] };
    const firstTime = equity[0]?.time;
    const lastTime = equity.at(-1)?.time;
    const storedMarkets = (storedConfig.symbols ?? symbols).map((symbol) => ({
      symbol,
      candles15m: loadCandles(symbol, "15m"),
      candles1h: loadCandles(symbol, "1h"),
    }));
    const buyAndHold = buyAndHoldReturn(storedMarkets, storedConfig, firstTime, lastTime);
    const html = renderTearSheet({
      title: "CoinDCX Backtest Tear Sheet",
      runId: run.id,
      metrics: {
        initialCapital: run.initial_capital,
        finalEquity: run.final_equity,
        returnPercent: run.total_return,
        maxDrawdownPercent: run.max_drawdown,
        totalTrades: run.total_trades,
        sharpeRatio: stats?.sharpe_ratio ?? 0,
        winRatePercent: stats?.win_rate ?? 0,
        profitFactor: stats?.profit_factor ?? 0,
      },
      buyAndHoldReturn: buyAndHold,
      equity,
      trades: rows.map((row) => ({
        symbol: row.symbol,
        entryTime: row.entry_time,
        exitTime: row.exit_time,
        entryPrice: row.entry_price,
        exitPrice: row.exit_price,
        quantity: row.quantity,
        pnl: row.pnl,
        reason: row.exit_reason,
      })),
    });
    await Bun.write(output, html);
    console.log(`Tear sheet written to ${output}`);
    return;
  }

  if (command === "backtest") {
    const markets = loadConfiguredMarkets();

    for (const market of markets) {
      if (market.candles15m.length < 200 || market.candles1h.length < 50) {
        throw new Error(`Insufficient historical data for ${market.symbol}`);
      }
    }

    const backtestConfig = makeBacktestConfig();

    const result = runBacktest(markets, backtestConfig);

    const metrics = calculateMetrics(result.initialCapital, result.finalEquity, result.trades, result.equityCurve);

    const id = randomUUID();

    saveBacktest(id, { ...backtestConfig, symbols: typedSymbols }, { ...result, metrics });

    console.log("\nBACKTEST REPORT");
    console.table(metrics);
    console.log("Run ID:", id);

    const all15m = markets.flatMap((market) => market.candles15m.map((candle) => candle.time)).sort((a, b) => a - b);
    const cutoff = all15m[Math.floor(all15m.length * 0.8)];
    const outOfSample =
      cutoff === undefined
        ? []
        : markets.map((market) => ({
            ...market,
            candles15m: market.candles15m.filter((candle) => candle.time >= cutoff),
            candles1h: market.candles1h.filter((candle) => candle.time >= cutoff - 21 * 60 * 60_000),
          }));
    if (outOfSample.every((market) => market.candles15m.length > 30 && market.candles1h.length > 22)) {
      const oos = runBacktest(outOfSample, backtestConfig);
      console.log("Out-of-sample (last 20%):", {
        returnPercent: oos.totalReturn,
        maxDrawdown: oos.maxDrawdown,
        trades: oos.totalTrades,
      });
    } else {
      console.log("Out-of-sample (last 20%): insufficient candles for a reliable split");
    }

    const buyAndHold = buyAndHoldReturn(markets, backtestConfig);
    console.log("Equal-weight buy-and-hold baseline after fees and slippage:", buyAndHold, "%");
    const reportPath = `backtest-${id}.html`;
    await Bun.write(
      reportPath,
      renderTearSheet({
        title: "CoinDCX Backtest Tear Sheet",
        runId: id,
        metrics,
        buyAndHoldReturn: buyAndHold,
        equity: result.equityCurve,
        trades: result.trades,
      }),
    );
    console.log("Tear sheet:", reportPath);

    return;
  }

  if (command === "report") {
    const rows = db
      .prepare(
        `
      SELECT
        id,
        initial_capital,
        final_equity,
        total_return,
        max_drawdown,
        total_trades,
        status,
        backtest_metrics.sharpe_ratio,
        backtest_metrics.win_rate,
        backtest_metrics.profit_factor
      FROM backtest_runs
      LEFT JOIN backtest_metrics ON backtest_metrics.run_id = backtest_runs.id
      ORDER BY started_at DESC
      LIMIT 10
    `,
      )
      .all();

    console.table(rows);
    return;
  }

  if (command === "status") {
    const runs = db
      .prepare(
        `
      SELECT COUNT(*) AS total_runs
      FROM backtest_runs
    `,
      )
      .get();

    console.log("Database status:", runs);
    const paper = db.prepare("SELECT balance AS cash, realized_pnl FROM engine_paper_state WHERE id=1").get();
    const positionCount = db.prepare("SELECT COUNT(*) AS open_positions FROM engine_paper_positions").get();
    console.log("Paper account:", paper ?? { status: "not initialized", initialCapital: config.capital });
    console.log("Paper positions:", positionCount ?? { open_positions: 0 });
    return;
  }

  if (command === "export") {
    const output = process.argv[3];
    if (!output) throw new Error("Usage: bun run index.ts export <file.csv>");
    const rows = db
      .prepare(
        "SELECT run_id, symbol, side, entry_time, exit_time, entry_price, exit_price, quantity, entry_fee, exit_fee, pnl, exit_reason FROM (SELECT run_id, symbol, side, entry_time, exit_time, entry_price, exit_price, quantity, entry_fee, exit_fee, pnl, exit_reason FROM trades UNION ALL SELECT NULL AS run_id, coin AS symbol, 'BUY' AS side, CAST(strftime('%s',opened_at) AS INTEGER)*1000 AS entry_time, CAST(strftime('%s',closed_at) AS INTEGER)*1000 AS exit_time, entry_price, exit_price, quantity, NULL AS entry_fee, NULL AS exit_fee, realized_pnl AS pnl, 'PAPER_EXIT' AS exit_reason FROM engine_paper_trades) ORDER BY entry_time ASC",
      )
      .all() as Array<Record<string, unknown>>;
    const keys = [
      "run_id",
      "symbol",
      "side",
      "entry_time",
      "exit_time",
      "entry_price",
      "exit_price",
      "quantity",
      "entry_fee",
      "exit_fee",
      "pnl",
      "exit_reason",
    ];
    const csv = [
      keys.join(","),
      ...rows.map((row) =>
        keys
          .map((key) => {
            const value = row[key];
            const text = value === null || value === undefined ? "" : String(value);
            return `"${text.replaceAll('"', '""')}"`;
          })
          .join(","),
      ),
    ].join("\n");
    await Bun.write(output, `${csv}\n`);
    console.log(`Exported ${rows.length} trades to ${output}`);
    return;
  }

  if (command === "export-candles") {
    const symbol = process.argv[3]?.toUpperCase();
    const output = process.argv[4];
    if (!symbol || !output || !supportedSymbols.has(symbol))
      throw new Error("Usage: bun run index.ts export-candles <symbol> <file.csv>");
    const rows = loadCandles(symbol, "15m");
    const csv = [
      "time,open,high,low,close,volume",
      ...rows.map((candle) =>
        [candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume].join(","),
      ),
    ].join("\n");
    await Bun.write(output, `${csv}\n`);
    console.log(`Exported ${rows.length} ${symbol} 15m candles to ${output}`);
    return;
  }

  console.log(`
        CoinDCX PaperTrader

        Commands:
        download --days 180
        backtest
        walk-forward [report.html]
        tearsheet [report.html]
        report
        status
        export <file.csv>
        export-candles <symbol> <file.csv>
        paper
    `);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
