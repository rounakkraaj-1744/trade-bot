import { describe, expect, test } from "bun:test";
import { runBacktest } from "./engine.js";
import type { Candle } from "../domain/types";

function fixture(nextOpenClose: number): Candle[] {
  return Array.from({ length: 300 }, (_, index) => {
    const close = index < 100 ? 100 - index * 0.2 : index < 200 ? 80 + (index - 100) * 0.3 : 110 - (index - 200) * 0.25;
    const open = index === 201 ? 100 : close;
    const finalClose = index === 201 ? nextOpenClose : close;
    return {
      time: index * 15 * 60_000,
      open,
      high: Math.max(open, finalClose) + 1,
      low: Math.min(open, finalClose) - 1,
      close: finalClose,
      volume: 1,
    };
  });
}

describe("backtest execution timing", () => {
  test("the next candle close cannot influence a fill at that candle's open", () => {
    const candles1h = Array.from({ length: 80 }, (_, index) => {
      const close = 100 + index * 0.2;
      return { time: index * 60 * 60_000, open: close, high: close + 1, low: close - 1, close, volume: 4 };
    });
    const config = {
      fastEMA: 3,
      slowEMA: 8,
      rsiPeriod: 3,
      rsiMin: 0,
      rsiMax: 100,
      latencyMs: 0,
      latencySlippagePerSecond: 0,
    };
    const ordinary = runBacktest([{ symbol: "BTCUSDT", candles15m: fixture(100), candles1h }], config);
    const alteredClose = runBacktest([{ symbol: "BTCUSDT", candles15m: fixture(1_000), candles1h }], config);
    const first = ordinary.trades.find((trade) => trade.entryTime === 105 * 15 * 60_000);
    const changed = alteredClose.trades.find((trade) => trade.entryTime === 105 * 15 * 60_000);
    expect(first).toBeDefined();
    expect(changed).toBeDefined();
    expect(changed!.entryPrice).toBe(first!.entryPrice);
    expect(changed!.quantity).toBeCloseTo(first!.quantity, 8);
  });
});
