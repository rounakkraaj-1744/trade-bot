import { describe, expect, test } from "bun:test";
import type { Candle } from "../domain/types";
import type { Strategy } from "../strategy/types";
import { TradingEngine } from "./trading-engine.js";
import { EmaRsiStrategy } from "../strategy/strategy.js";
import { simulateMarketFill } from "../execution/fills.js";
import type { Trade } from "../backtest/types.js";

const strategy: Strategy = {
  name: "length-signal",
  onCandle: (candles) => (candles.length === 2 ? "BUY" : "HOLD"),
};

function candle(time: number, close: number): Candle {
  return { time, open: close, high: close, low: close, close, volume: 1 };
}

describe("TradingEngine", () => {
  test("recorded candles and live ticks produce the same close decision", () => {
    const recorded = new TradingEngine(strategy, 60_000);
    recorded.onCandle("BTCUSDT", candle(0, 100), { hasPosition: false });
    const fromCandle = recorded.onCandle("BTCUSDT", candle(60_000, 101), { hasPosition: false });

    const live = new TradingEngine(strategy, 60_000);
    live.onTick("BTCUSDT", 100, 1_000, { hasPosition: false });
    live.onTick("BTCUSDT", 101, 61_000, { hasPosition: false });
    const fromTicks = live.onTick("BTCUSDT", 102, 121_000, { hasPosition: false });
    expect(fromTicks?.signal).toBe(fromCandle.signal);
    expect(fromTicks?.candle.close).toBe(fromCandle.candle.close);
  });

  test("recorded candles and streamed ticks produce identical trades and final equity", () => {
    const settings = { fastEMA: 2, slowEMA: 4, rsiPeriod: 2, rsiMin: 0, rsiMax: 100 };
    const trendCandles = Array.from({ length: 8 }, (_, index) => ({
      time: (index - 8) * 60 * 60_000,
      open: 80 + index * 4,
      high: 84 + index * 4,
      low: 76 + index * 4,
      close: 80 + index * 4,
      volume: 1,
    }));
    const prices = [
      100, 99, 98, 97, 96, 95, 94, 95, 97, 100, 104, 108, 111, 109, 106, 102, 98, 95, 92, 90, 91, 93, 96, 100, 105, 110,
    ];
    const candles = prices.map((close, index) => ({
      time: index * 60_000,
      open: close,
      high: close + 0.5,
      low: close - 0.5,
      close,
      volume: 1,
    }));
    const run = (streamed: boolean) => {
      const engine = new TradingEngine(new EmaRsiStrategy(settings), 60_000);
      let cash = 5_000;
      let position: { quantity: number; price: number; fee: number; entryTime: number } | undefined;
      const trades: Trade[] = [];
      let pending: "BUY" | "SELL" | "HOLD" = "HOLD";
      for (let index = 0; index < candles.length; index++) {
        const bar = candles[index]!;
        if (streamed) {
          const decision = engine.onTick("BTCUSDT", bar.open, bar.time, {
            hasPosition: Boolean(position),
            trendCandles,
          });
          if (decision) pending = decision.signal;
        } else if (index > 0) {
          pending = engine.onCandle("BTCUSDT", candles[index - 1]!, {
            hasPosition: Boolean(position),
            trendCandles,
          }).signal;
        }
        if (index > 0) {
          if (pending === "BUY" && !position) {
            const fill = simulateMarketFill("BUY", bar.open, 1, { feePercent: 0.002, slippagePercent: 0.001 });
            const quantity = Math.min((cash * 0.005) / (fill.price * 0.015), (cash * 0.3) / fill.price);
            const fee = quantity * fill.price * 0.002;
            cash -= quantity * fill.price + fee;
            position = { quantity, price: fill.price, fee, entryTime: bar.time };
          } else if (pending === "SELL" && position) {
            const fill = simulateMarketFill("SELL", bar.open, position.quantity, {
              feePercent: 0.002,
              slippagePercent: 0.001,
            });
            const pnl = fill.quoteAmount - fill.fee - position.quantity * position.price - position.fee;
            cash += fill.quoteAmount - fill.fee;
            trades.push({
              symbol: "BTCUSDT",
              entryTime: position.entryTime,
              exitTime: bar.time,
              entryPrice: position.price,
              exitPrice: fill.price,
              quantity: position.quantity,
              pnl,
              reason: "BEARISH_CROSS",
            });
            position = undefined;
          }
        }
        if (streamed) {
          engine.onTick("BTCUSDT", bar.high, bar.time + 1, { hasPosition: Boolean(position), trendCandles });
          engine.onTick("BTCUSDT", bar.low, bar.time + 2, { hasPosition: Boolean(position), trendCandles });
          engine.onTick("BTCUSDT", bar.close, bar.time + 3, { hasPosition: Boolean(position), trendCandles });
        }
      }
      if (position) {
        const fill = simulateMarketFill("SELL", candles.at(-1)!.close, position.quantity, {
          feePercent: 0.002,
          slippagePercent: 0.001,
        });
        const pnl = fill.quoteAmount - fill.fee - position.quantity * position.price - position.fee;
        cash += fill.quoteAmount - fill.fee;
        trades.push({
          symbol: "BTCUSDT",
          entryTime: position.entryTime,
          exitTime: candles.at(-1)!.time,
          entryPrice: position.price,
          exitPrice: fill.price,
          quantity: position.quantity,
          pnl,
          reason: "END_OF_BACKTEST",
        });
      }
      return { trades, finalEquity: cash };
    };
    const recorded = run(false);
    const streamed = run(true);
    expect(recorded.trades.length).toBeGreaterThan(0);
    expect(streamed.trades).toEqual(recorded.trades);
    expect(streamed.finalEquity).toBeCloseTo(recorded.finalEquity, 8);
  });

  test("rejects duplicate and out-of-order recorded candles after feed corruption", () => {
    const engine = new TradingEngine(strategy, 60_000);
    engine.onCandle("BTCUSDT", candle(60_000, 100), { hasPosition: false });
    expect(() => engine.onCandle("BTCUSDT", candle(60_000, 101), { hasPosition: false })).toThrow("Non-increasing");
    expect(() => engine.onCandle("BTCUSDT", candle(0, 101), { hasPosition: false })).toThrow("Non-increasing");
  });

  test("long tick gaps discard incomplete candles and reset strategy warmup", () => {
    const engine = new TradingEngine(strategy, 60_000);
    engine.onTick("BTCUSDT", 100, 1_000, { hasPosition: false });
    const gapDecision = engine.onTick("BTCUSDT", 120, 601_000, { hasPosition: false });
    expect(gapDecision).toBeUndefined();
    expect(engine.getHistory("BTCUSDT")).toHaveLength(0);
  });
});
