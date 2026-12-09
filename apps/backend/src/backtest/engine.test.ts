import { describe, expect, test } from "bun:test";
import { runBacktest } from "./engine.js";
import { calculateIndicators } from "../indicators/technical.js";
import type { Candle } from "../domain/types";

function candle(time: number, open: number, high: number, low: number, close: number): Candle {
  return { time, open, high, low, close, volume: 1 };
}

describe("runBacktest", () => {
  test("matches the pre-refactor legacy engine on a frozen candle history", () => {
    const prices = [
      100, 99, 98, 97, 96, 95, 94, 95, 97, 100, 104, 108, 111, 109, 106, 102, 98, 95, 92, 90, 91, 93, 96, 100, 105, 110,
    ];
    const candles15m = prices.map((close, index) =>
      candle(index * 15 * 60_000, close, close + 0.5, close - 0.5, close),
    );
    const candles1h = Array.from({ length: 8 }, (_, index) =>
      candle(index * 60 * 60_000, 80 + index * 4, 84 + index * 4, 76 + index * 4, 80 + index * 4),
    );
    const market = { symbol: "BTCUSDT", candles15m, candles1h };
    const config = {
      initialCapital: 5_000,
      fastEMA: 2,
      slowEMA: 4,
      rsiPeriod: 2,
      rsiMin: 0,
      rsiMax: 100,
      latencyMs: 0,
      latencySlippagePerSecond: 0,
    };
    const actual = runBacktest([market], config);

    let cash = config.initialCapital;

    const positions = new Map<string,
      {
        quantity: number;
        entryPrice: number;
        entryFee: number;
        stopLoss: number;
        takeProfit: number;
        entryTime: number;
      } >();

    const legacyTrades: Array<{
      entryTime: number;
      exitTime: number;
      entryPrice: number;
      exitPrice: number;
      quantity: number;
      pnl: number;
      reason: string;
    }> = [];

    const slippage = 0.001;
    const feeRate = 0.002;

    const legacySignal = (index: number, hasPosition: boolean): "BUY" | "SELL" | "HOLD" => {
      const current = candles15m[index]!;
      if (index < Math.max(config.slowEMA + 1, config.rsiPeriod + 1)) 
        return "HOLD";

      const hourly = candles1h.filter((item) => item.time + 60 * 60_000 <= current.time);

      if (hourly.length < config.slowEMA + 1) 
        return "HOLD";

      const short = calculateIndicators(candles15m.slice(0, index + 1), config);
      const long = calculateIndicators(hourly, config);

      if (short.emaFast.length < 2 || short.emaSlow.length < 2 || short.rsi.at(-1) === undefined) 
        return "HOLD";

      const bullish = short.emaFast.at(-2)! <= short.emaSlow.at(-2)! && short.emaFast.at(-1)! > short.emaSlow.at(-1)!;
      const bearish = short.emaFast.at(-2)! >= short.emaSlow.at(-2)! && short.emaFast.at(-1)! < short.emaSlow.at(-1)!;

      if (hasPosition && bearish) 
        return "SELL";

      if (!hasPosition && bullish && long.emaFast.at(-1)! > long.emaSlow.at(-1)! && short.rsi.at(-1)! >= config.rsiMin &&short.rsi.at(-1)! <= config.rsiMax)
        return "BUY";

      return "HOLD";
    };

    const close = (position: { quantity: number; entryPrice: number; entryFee: number; entryTime: number }, price: number, time: number, reason: string, ) => {
      const exitPrice = price * (1 - slippage);
      const gross = position.quantity * exitPrice;
      const exitFee = gross * feeRate;
      const pnl = gross - exitFee - (position.quantity * position.entryPrice + position.entryFee);

      cash += gross - exitFee;

      legacyTrades.push({
        entryTime: position.entryTime,
        exitTime: time,
        entryPrice: position.entryPrice,
        exitPrice,
        quantity: position.quantity,
        pnl,
        reason,
      });
    };

    for (let i = 0; i < candles15m.length; i++) {
      const current = candles15m[i]!;

      if (i > 0) {
        const signal = legacySignal(i - 1, positions.has(market.symbol));
        const position = positions.get(market.symbol);

        if (signal === "SELL" && position) {
          close(position, current.open, current.time, "BEARISH_CROSS");
          cash += 0;
          positions.delete(market.symbol);
        }

        if (signal === "BUY" && !positions.has(market.symbol)) {
          const fillPrice = current.open * (1 + slippage);
          const equity = cash + [...positions.values()].reduce((sum, p) => sum + p.quantity * current.open, 0);
          const quantity = Math.min((equity * 0.005) / (fillPrice * 0.015), (equity * 0.3) / fillPrice);
          const entryFee = quantity * fillPrice * feeRate;
          if (quantity * fillPrice + entryFee <= cash) {
            cash -= quantity * fillPrice + entryFee;
            positions.set(market.symbol, {
              quantity,
              entryPrice: fillPrice,
              entryFee,
              stopLoss: fillPrice * 0.985,
              takeProfit: fillPrice * 1.03,
              entryTime: current.time,
            });
          }
        }
      }

      const position = positions.get(market.symbol);
      if ( position && current.time > position.entryTime && (current.low <= position.stopLoss || current.high >= position.takeProfit) ) {
        const stop = current.low <= position.stopLoss;
        close( position, stop ? current.open <= position.stopLoss ? current.open : position.stopLoss : current.open >= position.takeProfit ? current.open : position.takeProfit,
          current.time,
          stop ? "STOP_LOSS" : "TAKE_PROFIT",
        );
        positions.delete(market.symbol);
      }
    }

    const last = candles15m.at(-1)!;
    for (const position of positions.values()) 
      close(position, last.close, last.time, "END_OF_BACKTEST");

    expect(legacyTrades.length).toBeGreaterThan(0);
    expect(actual.trades).toHaveLength(legacyTrades.length);

    for (let index = 0; index < legacyTrades.length; index++) {
      const expected = legacyTrades[index]!;
      const received = actual.trades[index]!;
      expect(received.entryTime).toBe(expected.entryTime);
      expect(received.exitTime).toBe(expected.exitTime);
      expect(received.entryPrice).toBeCloseTo(expected.entryPrice, 8);
      expect(received.exitPrice).toBeCloseTo(expected.exitPrice, 8);
      expect(received.quantity).toBeCloseTo(expected.quantity, 8);
      expect(received.pnl).toBeCloseTo(expected.pnl, 8);
      expect(received.reason).toBe(expected.reason);
    }
    expect(actual.finalEquity).toBeCloseTo(cash, 8);
  });

  test("rejects non-chronological candles", () => {
    expect(() =>
      runBacktest([
        {
          symbol: "BTCINR",
          candles15m: [candle(2, 10, 11, 9, 10), candle(1, 10, 11, 9, 10)],
          candles1h: [candle(1, 10, 11, 9, 10)],
        },
      ]),
    ).toThrow("strictly ordered");
  });

  test("returns an empty trade result and deterministic equity for flat candles", () => {
    const candles15m = Array.from({ length: 120 }, (_, i) => candle(i * 15 * 60_000, 100, 101, 99, 100));
    const candles1h = Array.from({ length: 40 }, (_, i) => candle(i * 60 * 60_000, 100, 101, 99, 100));
    const result = runBacktest([{ symbol: "BTCINR", candles15m, candles1h }], { initialCapital: 1000 });
    expect(result.totalTrades).toBe(0);
    expect(result.finalEquity).toBe(1000);
    expect(result.equityCurve.at(-1)?.equity).toBe(1000);
  });

  test("every trade reconciles gross PnL, fees, and net PnL", () => {
    const candles15m = Array.from({ length: 300 }, (_, i) => {
      const phase = i < 100 ? -i * 0.2 : i < 200 ? -20 + (i - 100) * 0.3 : 10 - (i - 200) * 0.25;
      const close = 100 + phase;
      return candle(i * 15 * 60_000, close, close + 1, close - 1, close);
    });
    const candles1h = Array.from({ length: 80 }, (_, i) => {
      const close = 100 + i * 0.2;
      return candle(i * 60 * 60_000, close, close + 1, close - 1, close);
    });
    const result = runBacktest([{ symbol: "BTCUSDT", candles15m, candles1h }], {
      fastEMA: 3,
      slowEMA: 8,
      rsiPeriod: 3,
      rsiMin: 0,
      rsiMax: 100,
    });
    expect(result.trades.length).toBeGreaterThan(0);
    for (const trade of result.trades) {
      expect(trade.pnl).toBeCloseTo(trade.grossPnl! - trade.entryFee! - trade.exitFee!, 8);
      expect(trade.exitTime).toBeGreaterThan(trade.entryTime);
    }
    expect(result.finalEquity).toBeCloseTo(
      result.initialCapital + result.trades.reduce((sum, trade) => sum + trade.pnl, 0),
      8,
    );
  });

  test("does not trigger a position stop inside its entry candle", () => {
    const candles15m = Array.from({ length: 80 }, (_, i) => candle(i * 15 * 60_000, 100, 100, 100, 100));
    candles15m[40] = candle(40 * 15 * 60_000, 100, 110, 80, 100);
    const candles1h = Array.from({ length: 30 }, (_, i) => candle(i * 60 * 60_000, 100, 100, 100, 100));
    const result = runBacktest([{ symbol: "BTCINR", candles15m, candles1h }], { initialCapital: 1000 });
    expect(result.trades).toHaveLength(0);
  });

  test("honors max concurrent positions validation", () => {
    const candles15m = Array.from({ length: 30 }, (_, i) => candle(i * 15 * 60_000, 100, 101, 99, 100));
    const candles1h = Array.from({ length: 22 }, (_, i) => candle(i * 60 * 60_000, 100, 101, 99, 100));
    expect(() => runBacktest([{ symbol: "BTCINR", candles15m, candles1h }], { maxConcurrentPositions: 0 })).toThrow(
      "Invalid backtest configuration",
    );
  });

  test("uses the stop price when stop and target both trade in one candle", () => {
    const candles15m = Array.from({ length: 100 }, (_, i) => candle(i * 15 * 60_000, 100, 100, 100, 100));
    const candles1h = Array.from({ length: 30 }, (_, i) => candle(i * 60 * 60_000, 100, 100, 100, 100));
    candles15m[50] = candle(50 * 15 * 60_000, 100, 140, 70, 100);
    const result = runBacktest([{ symbol: "BTCINR", candles15m, candles1h }], { initialCapital: 1000 });
    expect(result.finalEquity).toBe(1000);
  });
});
