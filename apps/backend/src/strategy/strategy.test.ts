import { describe, expect, test } from "bun:test";
import { CandleBuilder, EmaRsiStrategy, aggregateCandles } from "./strategy.js";
import type { Strategy } from "./types";
import { calculateIndicators } from "../indicators/technical.js";
import type { Candle } from "../domain/types";
import { getSignal } from "./ema-rsi.js";
import { TradingEngine } from "../engine/trading-engine.js";

describe("CandleBuilder", () => {
  test("aggregates ticks and closes a candle on the next interval", () => {
    const builder = new CandleBuilder(60_000);
    expect(builder.onTick(100, 1_000)).toBeUndefined();
    expect(builder.onTick(105, 30_000)).toBeUndefined();
    expect(builder.onTick(98, 59_000)).toBeUndefined();
    expect(builder.onTick(102, 60_000)).toEqual({
      time: 0,
      open: 100,
      high: 105,
      low: 98,
      close: 98,
      volume: 0,
    });
    expect(builder.formingCandle).toEqual({
      time: 60_000,
      open: 102,
      high: 102,
      low: 102,
      close: 102,
      volume: 0,
    });
  });

  test("ignores invalid and out-of-order ticks within and across candle buckets", () => {
    const builder = new CandleBuilder(60_000);
    builder.onTick(100, 60_000);
    expect(builder.onTick(-1, 61_000)).toBeUndefined();
    builder.onTick(102, 90_000);
    expect(builder.onTick(99, 80_000)).toBeUndefined();
    builder.onTick(101, 120_000);
    expect(builder.onTick(99, 90_000)).toBeUndefined();
    expect(builder.formingCandle?.close).toBe(101);
  });
});

describe("EmaRsiStrategy indicator stream", () => {
  test("incremental indicators match the reference indicator library", () => {
    const strategy = new EmaRsiStrategy({ fastEMA: 5, slowEMA: 12, rsiPeriod: 7, rsiMin: 40, rsiMax: 70 });
    const candles: Candle[] = Array.from({ length: 160 }, (_, index) => {
      const close = 100 + Math.sin(index / 5) * 8 + index * 0.03;
      return { time: index * 15 * 60_000, open: close, high: close + 1, low: close - 1, close, volume: 1 };
    });
    for (const candle of candles) strategy.onCandle([candle], { symbol: "TEST", hasPosition: false });
    const expected = calculateIndicators(candles, { fastEMA: 5, slowEMA: 12, rsiPeriod: 7 });
    const actual = strategy.getLatestIndicators("TEST");
    expect(actual.fastEMA).toBeCloseTo(expected.emaFast.at(-1)!, 8);
    expect(actual.slowEMA).toBeCloseTo(expected.emaSlow.at(-1)!, 8);
    expect(actual.rsi).toBe(expected.rsi.at(-1));
  });

  test("streamed signals match the reference strategy for the same candle history", () => {
    const settings = { fastEMA: 5, slowEMA: 12, rsiPeriod: 7, rsiMin: 40, rsiMax: 70 };
    const candles: Candle[] = Array.from({ length: 420 }, (_, index) => {
      const close = 100 + Math.sin(index / 9) * 8 + Math.sin(index / 31) * 11 + index * 0.01;
      return { time: index * 15 * 60_000, open: close, high: close + 1, low: close - 1, close, volume: 1 };
    });
    const hourly = aggregateCandles(candles, 60 * 60_000);
    const engine = new TradingEngine(new EmaRsiStrategy(settings), 15 * 60_000);
    for (let index = 0; index < candles.length; index++) {
      const current = candles[index]!;
      const actual = engine.onCandle("TEST", current, { hasPosition: false }).signal;
      const expected = getSignal(candles.slice(0, index + 1), hourly, index, false, settings);
      expect(actual).toBe(expected);
    }
  });

  test("hourly filter ignores the still-open hourly candle", () => {
    const settings = { fastEMA: 2, slowEMA: 3, rsiPeriod: 2, rsiMin: 0, rsiMax: 100 };
    const short = Array.from({ length: 40 }, (_, index) => {
      const close = index < 30 ? 100 - index : 70 + (index - 30) * 0.5;
      return { time: index * 15 * 60_000, open: close, high: close, low: close, close, volume: 1 };
    });
    const hourly = Array.from({ length: 10 }, (_, index) => {
      const close = index < 8 ? 100 + index : 100 + (index - 8) * 100;
      return { time: index * 60 * 60_000, open: close, high: close, low: close, close, volume: 4 };
    });
    const pendingHour = { time: 10 * 60 * 60_000, open: 1_000, high: 1_000, low: 1_000, close: 1_000, volume: 4 };
    const baseline = new EmaRsiStrategy(settings);
    const mutated = new EmaRsiStrategy(settings);
    const baselineSignals: string[] = [];
    const mutatedSignals: string[] = [];
    for (const candle of short) {
      baselineSignals.push(baseline.onCandle([candle], { symbol: "X", hasPosition: false, trendCandles: hourly }));
      mutatedSignals.push(
        mutated.onCandle([candle], { symbol: "X", hasPosition: false, trendCandles: [...hourly, pendingHour] }),
      );
    }
    expect(baselineSignals).toContain("BUY");
    expect(mutatedSignals).toEqual(baselineSignals);
  });
});
