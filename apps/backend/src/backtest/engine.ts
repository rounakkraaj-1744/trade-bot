import type { Candle } from "../domain/types";
import type { BacktestConfig, Market, Position, Trade } from "./types";
import { simulateMarketFill } from "../execution/fills.js";
import { EmaRsiStrategy } from "../strategy/strategy.js";
import { TradingEngine } from "../engine/trading-engine.js";
import { isValidCandle } from "../domain/candle.js";

const DEFAULT_CONFIG: BacktestConfig = {
  initialCapital: 5000,
  riskPerTrade: 0.005,
  maxPositionPercent: 0.3,
  stopLossPercent: 0.015,
  takeProfitPercent: 0.03,
  feePercent: 0.002,
  slippagePercent: 0.001,
  latencyMs: 250,
  latencySlippagePerSecond: 0.0001,
  maxBookParticipation: 0.25,
  dailyLossLimit: 100,
  maxConcurrentPositions: 2,
  fastEMA: 9,
  slowEMA: 21,
  rsiPeriod: 14,
  rsiMin: 50,
  rsiMax: 68,
};

export function runBacktest(markets: Market[], overrides: Partial<BacktestConfig> = {}) {
  const cfg = { ...DEFAULT_CONFIG, ...overrides };
  const engine = new TradingEngine(
    new EmaRsiStrategy({
      fastEMA: cfg.fastEMA,
      slowEMA: cfg.slowEMA,
      rsiPeriod: cfg.rsiPeriod,
      rsiMin: cfg.rsiMin,
      rsiMax: cfg.rsiMax,
    }),
    15 * 60_000,
  );
  const pendingSignals = new Map<string, "BUY" | "SELL" | "HOLD">();

  if (cfg.initialCapital <= 0 || cfg.riskPerTrade <= 0 || cfg.maxPositionPercent <= 0 || cfg.maxPositionPercent > 1 || cfg.stopLossPercent <= 0 || cfg.takeProfitPercent <= 0 || cfg.feePercent < 0 || cfg.slippagePercent < 0 || cfg.dailyLossLimit <= 0 || !Number.isInteger(cfg.maxConcurrentPositions) || cfg.maxConcurrentPositions < 1) {
    throw new Error("Invalid backtest configuration");
  }

  if (!Number.isFinite(cfg.latencyMs) || cfg.latencyMs < 0 || !Number.isFinite(cfg.latencySlippagePerSecond) || cfg.latencySlippagePerSecond < 0 || !Number.isFinite(cfg.maxBookParticipation) || cfg.maxBookParticipation <= 0 || cfg.maxBookParticipation > 1 )
    throw new Error("Invalid simulated execution settings");

  if (!Number.isInteger(cfg.fastEMA) || !Number.isInteger(cfg.slowEMA) || cfg.fastEMA < 1 || cfg.fastEMA >= cfg.slowEMA || !Number.isInteger(cfg.rsiPeriod) || cfg.rsiPeriod < 1 ||cfg.rsiMin < 0 || cfg.rsiMax > 100 ||  cfg.rsiMin > cfg.rsiMax || !Number.isFinite(cfg.feePercent) || !Number.isFinite(cfg.slippagePercent) || cfg.slippagePercent >= 1) {
    throw new Error("Invalid backtest strategy or execution configuration");
  }

  if (!markets.length || markets.some((m) => !m.candles15m.length || !m.candles1h.length))
    throw new Error("Backtest requires non-empty 15m and 1h candle series for every market");

  if (new Set(markets.map((m) => m.symbol)).size !== markets.length)
    throw new Error("Backtest market symbols must be unique");

  for (const market of markets) {
    if ( market.candles15m.some((candle) => !isValidCandle(candle)) || market.candles1h.some((candle) => !isValidCandle(candle)) )
      throw new Error(`Invalid OHLCV candle for ${market.symbol}`);

    if ( market.candles15m.some((c, i) => i > 0 && c.time <= market.candles15m[i - 1]!.time) || market.candles1h.some((c, i) => i > 0 && c.time <= market.candles1h[i - 1]!.time)) {
      throw new Error(`Candles for ${market.symbol} must be strictly ordered by timestamp`);
    }
  }

  let cash = cfg.initialCapital;
  let realizedPnL = 0;

  const positions = new Map<string, Position>();
  const trades: Trade[] = [];
  const allTimes = [...new Set(markets.flatMap((m) => m.candles15m.map((c) => c.time)))].sort((a, b) => a - b);
  const equityCurve: Array<{ time: number; equity: number; cash: number; realizedPnL: number; unrealizedPnL: number }> = [];
  const dailyPnL = new Map<string, number>();
  const dailyStartEquity = new Map<string, number>();
  const haltedDays = new Set<string>();
  const tradeFees = new Map<string, { entryFee: number; exitFee: number }>();
  const marks = new Map<string, number>();
  const candlesAtTime = new Map<number, Array<{ market: Market; candle: Candle }>>();

  const candleBySymbolAndTime = new Map<string, Candle>();
  for (const market of markets)
    for (const candle of market.candles15m) candleBySymbolAndTime.set(`${market.symbol}:${candle.time}`, candle);

  const events = markets.flatMap((market) =>
      market.candles15m.map((candle, index) => ({
        market,
        candle,
        index,
      })),
    ).sort((a, b) => a.candle.time - b.candle.time || a.market.symbol.localeCompare(b.market.symbol));
  for (const event of events) {
    const atTime = candlesAtTime.get(event.candle.time) ?? [];
    atTime.push({ market: event.market, candle: event.candle });
    candlesAtTime.set(event.candle.time, atTime);
  }

  function markEquity() {
    let equity = cash;

    for (const position of positions.values()) {
      const mark = marks.get(position.symbol);

      if (mark !== undefined)
        equity += position.quantity * mark;
    }

    return equity;
  }

  let currentTime = 0;
  let peakEquity = cash;
  let maxDrawdown = 0;

  function updateDrawdown(equity: number) {
    peakEquity = Math.max(peakEquity, equity);
    maxDrawdown = Math.max(maxDrawdown, peakEquity > 0 ? (peakEquity - equity) / peakEquity : 0);
  }

  function closePosition(position: Position, price: number, time: number, reason: string) {
    const exit = simulateMarketFill("SELL", price, position.quantity, cfg);
    const exitPrice = exit.price;
    const gross = exit.quoteAmount;
    const exitFee = exit.fee;
    const entryCost = position.quantity * position.entryPrice + position.entryFee;
    const netProceeds = gross - exitFee;
    const pnl = netProceeds - entryCost;

    cash += netProceeds;
    realizedPnL += pnl;

    const day = new Date(time).toISOString().slice(0, 10);

    dailyPnL.set(day, (dailyPnL.get(day) ?? 0) + pnl);

    trades.push({
      symbol: position.symbol,
      entryTime: position.entryTime,
      exitTime: time,
      entryPrice: position.entryPrice,
      exitPrice,
      quantity: position.quantity,
      pnl,
      grossPnl: position.quantity * (exitPrice - position.entryPrice),
      entryFee: position.entryFee,
      exitFee,
      reason,
    });

    tradeFees.set(`${position.symbol}:${position.entryTime}:${trades.length}`, {
      entryFee: position.entryFee,
      exitFee,
    });

    positions.delete(position.symbol);
  }

  for (const time of allTimes) {
    for (const event of events) {
      if (event.candle.time !== time)
        continue;
      const { market, candle, index } = event;

      currentTime = candle.time;

      for (const currentEvent of candlesAtTime.get(time) ?? [])
        marks.set(currentEvent.market.symbol, currentEvent.candle.open);

      const day = new Date(candle.time).toISOString().slice(0, 10);

      if (cfg.startTime !== undefined && candle.time < cfg.startTime)
        continue;

      const signal = pendingSignals.get(market.symbol) ?? "HOLD";

      if (index < 1)
        continue;

      if ((dailyPnL.get(day) ?? 0) <= -cfg.dailyLossLimit)
        haltedDays.add(day);

      const currentPosition = positions.get(market.symbol);

      if (signal === "SELL" && currentPosition) {
        closePosition(currentPosition, candle.open, candle.time, "BEARISH_CROSS");

        if ((dailyPnL.get(day) ?? 0) <= -cfg.dailyLossLimit)
          haltedDays.add(day);
      }

      if (signal === "BUY" && !positions.has(market.symbol) && !haltedDays.has(day) && positions.size < cfg.maxConcurrentPositions) {
        const equity = markEquity();
        const fill = simulateMarketFill("BUY", candle.open, 1, cfg);
        const fillPrice = fill.price;
        const riskAmount = equity * cfg.riskPerTrade;
        const riskQuantity = riskAmount / (fillPrice * cfg.stopLossPercent);
        const allocationQuantity = (equity * cfg.maxPositionPercent) / fillPrice;
        const quantity = Math.min(riskQuantity, allocationQuantity);
        const fee = quantity * fill.fee;
        const totalCost = quantity * fillPrice + fee;

        if (quantity > 0 && totalCost <= cash) {
          cash -= totalCost;

          positions.set(market.symbol, {
            symbol: market.symbol,
            quantity,
            entryPrice: fillPrice,
            entryFee: fee,
            stopLoss: fillPrice * (1 - cfg.stopLossPercent),
            takeProfit: fillPrice * (1 + cfg.takeProfitPercent),
            entryTime: candle.time,
          });
        }
      }
    }

    currentTime = time;

    for (const openPosition of [...positions.values()]) {
      const openCandle = candleBySymbolAndTime.get(`${openPosition.symbol}:${time}`);

      if (!openCandle || openCandle.time <= openPosition.entryTime) 
        continue;

      const stopHit = openCandle.low <= openPosition.stopLoss;
      const targetHit = openCandle.high >= openPosition.takeProfit;

      if (stopHit || targetHit) {
        const price = stopHit ? openCandle.open <= openPosition.stopLoss ? openCandle.open : openPosition.stopLoss : openCandle.open >= openPosition.takeProfit ? openCandle.open : openPosition.takeProfit;

        closePosition(openPosition, price, time, stopHit ? "STOP_LOSS" : "TAKE_PROFIT");

        const closeDay = new Date(time).toISOString().slice(0, 10);

        if ((dailyPnL.get(closeDay) ?? 0) <= -cfg.dailyLossLimit)
          haltedDays.add(closeDay);
      }
    }

    for (const market of markets) {
      const candle = candleBySymbolAndTime.get(`${market.symbol}:${time}`);

      if (!candle)
        continue;

      const decision = engine.onCandle(market.symbol, candle, {
        hasPosition: positions.has(market.symbol),
        trendCandles: market.candles1h,
      });
      pendingSignals.set(market.symbol, decision.signal);
      marks.set(market.symbol, candle.close);
    }

    const equity = markEquity();
    const day = new Date(time).toISOString().slice(0, 10);

    if (!dailyStartEquity.has(day)) 
      dailyStartEquity.set(day, equity);

    const dailyEquityPnL = equity - dailyStartEquity.get(day)!;

    if (dailyEquityPnL <= -cfg.dailyLossLimit) 
      haltedDays.add(day);

    updateDrawdown(equity);

    let unrealizedPnL = 0;
    for (const position of positions.values()) {
      const mark = candleBySymbolAndTime.get(`${position.symbol}:${time}`);
      if (mark)
        unrealizedPnL += position.quantity * mark.close - position.quantity * position.entryPrice - position.entryFee;
    }
    equityCurve.push({ time, equity, cash, realizedPnL, unrealizedPnL });
  }
  const lastTime = allTimes.at(-1);
  if (lastTime !== undefined) 
    currentTime = lastTime;

  for (const position of [...positions.values()]) {
    const market = markets.find((m) => m.symbol === position.symbol);
    const last = market?.candles15m.at(-1);

    if (last) {
      closePosition(position, last.close, last.time, "END_OF_BACKTEST");
    }
  }

  if (equityCurve.length > 0) {
    const finalPoint = equityCurve[equityCurve.length - 1]!;
    equityCurve.push({
      time: (lastTime ?? finalPoint.time) + 15 * 60_000,
      equity: cash,
      cash,
      realizedPnL,
      unrealizedPnL: 0,
    });
    peakEquity = Math.max(peakEquity, cash);
    maxDrawdown = Math.max(maxDrawdown, peakEquity > 0 ? (peakEquity - cash) / peakEquity : 0);
  }

  const finalEquity = cash;

  return {
    initialCapital: cfg.initialCapital,
    finalEquity,
    realizedPnL,
    totalReturn: (finalEquity / cfg.initialCapital - 1) * 100,
    maxDrawdown: maxDrawdown * 100,
    totalTrades: trades.length,
    trades,
    tradeFees,
    equityCurve,
    dailyPnL: Object.fromEntries(dailyPnL),
  };
}
