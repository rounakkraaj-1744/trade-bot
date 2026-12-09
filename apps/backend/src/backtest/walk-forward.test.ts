import { describe, expect, test } from "bun:test";
import { runWalkForward } from "./walk-forward.js";
import type { Market } from "./types";

describe("walk-forward selection", () => {
  test("uses prior windows for parameter selection and includes the final test window", () => {
    const candles15m = Array.from({ length: 500 }, (_, index) => {
      const close = 100 + Math.sin(index / 12) * 4 + index * 0.01;
      return { time: index * 15 * 60_000, open: close, high: close + 1, low: close - 1, close, volume: 1 };
    });
    const candles1h = Array.from({ length: 126 }, (_, index) => {
      const close = 100 + Math.sin(index / 3) * 4 + index * 0.04;
      return { time: index * 60 * 60_000, open: close, high: close + 1, low: close - 1, close, volume: 4 };
    });
    const market: Market = { symbol: "BTCUSDT", candles15m, candles1h };
    const result = runWalkForward([market], {
      initialCapital: 5_000,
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
    });
    expect(result.folds).toHaveLength(4);
    expect(result.folds.at(-1)?.testEnd).toBe(candles15m.at(-1)!.time + 15 * 60_000);
    expect(
      result.folds.every((fold) => fold.testStart > fold.trainStart && fold.selected.fastEMA < fold.selected.slowEMA),
    ).toBe(true);
  });

  test("changing future candles cannot change earlier parameter selection", () => {
    const makeMarket = (futureScale: number): Market => {
      const candles15m = Array.from({ length: 500 }, (_, index) => {
        const multiplier = index >= 380 ? futureScale : 1;
        const close = (100 + Math.sin(index / 12) * 4 + index * 0.01) * multiplier;
        return { time: index * 15 * 60_000, open: close, high: close + 1, low: close - 1, close, volume: 1 };
      });
      const candles1h = Array.from({ length: 126 }, (_, index) => {
        const multiplier = index >= 95 ? futureScale : 1;
        const close = (100 + Math.sin(index / 3) * 4 + index * 0.04) * multiplier;
        return { time: index * 60 * 60_000, open: close, high: close + 1, low: close - 1, close, volume: 4 };
      });
      return { symbol: "BTCUSDT", candles15m, candles1h };
    };
    const config = {
      initialCapital: 5_000,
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
    const original = runWalkForward([makeMarket(1)], config);
    const futureChanged = runWalkForward([makeMarket(0.1)], config);
    expect(original.folds[0]!.selected).toEqual(futureChanged.folds[0]!.selected);
    expect(original.folds[0]!.trainingReturn).toBe(futureChanged.folds[0]!.trainingReturn);
    expect(original.folds.at(-1)!.buyAndHoldReturn).not.toBe(futureChanged.folds.at(-1)!.buyAndHoldReturn);
  });
});
