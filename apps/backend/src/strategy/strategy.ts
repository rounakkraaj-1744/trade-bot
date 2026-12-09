import type { Candle } from "../domain/types";
import type { Strategy, StrategyContext, TradingSignal } from "./types";
import { EMA, RSI } from "technicalindicators";

export class EmaRsiStrategy implements Strategy {
  readonly name: string;
  private readonly settings: { fastEMA: number; slowEMA: number; rsiPeriod: number; rsiMin: number; rsiMax: number };
  private readonly states = new Map<string, MarketIndicatorState>();

  constructor(settings: { fastEMA: number; slowEMA: number; rsiPeriod: number; rsiMin: number; rsiMax: number }) {
    this.settings = settings;
    this.name = `EMA ${settings.fastEMA}/${settings.slowEMA} + RSI ${settings.rsiPeriod}`;
  }

  getLatestIndicators(symbol: string) {
    const state = this.states.get(symbol);
    return { fastEMA: state?.short.fast.at(-1), slowEMA: state?.short.slow.at(-1), rsi: state?.short.rsi.at(-1) };
  }

  onGap(symbol: string) {
    this.states.delete(symbol);
  }

  onCandle(candles: readonly Candle[], context: StrategyContext): TradingSignal {
    const current = candles.at(-1);
    if (!current) 
      return "HOLD";

    const key = context.symbol ?? "default";
    const state = this.states.get(key) ?? new MarketIndicatorState(this.settings);

    this.states.set(key, state);
    state.updateShort(candles);

    let hourlyFast: number | undefined;
    let hourlySlow: number | undefined;
    if (context.trendCandles) {
      const closedCount = closedHourlyCount(context.trendCandles, current.time);
      state.updateTrend(context.trendCandles, closedCount);
      hourlyFast = state.trend.fast.at(-1);
      hourlySlow = state.trend.slow.at(-1);
    } else {
      state.updateTrendFromShort();
      const closedCount = state.closedHourlyCount(current.time);
      if (closedCount >= this.settings.slowEMA + 1) {
        hourlyFast = state.trend.fast.at(-1);
        hourlySlow = state.trend.slow.at(-1);
      }
    }

    const fast = state.short.fast;
    const slow = state.short.slow;
    const rsi = state.short.rsi.at(-1);

    if (fast.length < 2 || slow.length < 2 || rsi === undefined || hourlyFast === undefined || hourlySlow === undefined)
      return "HOLD";

    const bullishCross = fast.at(-2)! <= slow.at(-2)! && fast.at(-1)! > slow.at(-1)!;
    const bearishCross = fast.at(-2)! >= slow.at(-2)! && fast.at(-1)! < slow.at(-1)!;

    if (context.hasPosition && bearishCross) 
      return "SELL";
    if (!context.hasPosition && bullishCross && hourlyFast > hourlySlow && rsi >= this.settings.rsiMin && rsi <= this.settings.rsiMax )
      return "BUY";

    return "HOLD";
  }
}

class IndicatorStream {
  private readonly fastEma: EMA;
  private readonly slowEma: EMA;
  private readonly rsiIndicator: RSI;
  fast: number[] = [];
  slow: number[] = [];
  rsi: number[] = [];
  private lastTime = -Infinity;

  constructor(settings: { fastEMA: number; slowEMA: number; rsiPeriod: number }) {
    this.fastEma = new EMA({ period: settings.fastEMA, values: [] });
    this.slowEma = new EMA({ period: settings.slowEMA, values: [] });
    this.rsiIndicator = new RSI({ period: settings.rsiPeriod, values: [] });
  }

  update(candles: readonly Candle[]) {
    for (const candle of candles) {
      if (candle.time <= this.lastTime)
        continue;

      this.lastTime = candle.time;

      const fast = this.fastEma.nextValue(candle.close);
      const slow = this.slowEma.nextValue(candle.close);
      const rsi = this.rsiIndicator.nextValue(candle.close);

      if (fast !== undefined)
        this.fast.push(fast);

      if (slow !== undefined)
        this.slow.push(slow);

      if (rsi !== undefined)
        this.rsi.push(rsi);
    }
  }
}

class MarketIndicatorState {
  readonly short: IndicatorStream;
  readonly trend: IndicatorStream;
  private lastShortTime = -Infinity;
  private aggregate: Candle[] = [];
  private currentHour?: Candle;
  private fedTrendCount = 0;

  constructor(settings: { fastEMA: number; slowEMA: number; rsiPeriod: number }) {
    this.short = new IndicatorStream(settings);
    this.trend = new IndicatorStream(settings);
  }

  updateShort(candles: readonly Candle[]) {
    const fresh = candles.filter((candle) => candle.time > this.lastShortTime);
    this.short.update(fresh);
    for (const candle of fresh) {
      this.lastShortTime = candle.time;

      const bucket = Math.floor(candle.time / (60 * 60_000)) * 60 * 60_000;

      if (!this.currentHour || bucket !== this.currentHour.time) {
        if (this.currentHour)
          this.aggregate.push(this.currentHour);

        this.currentHour = { ...candle, time: bucket };
      } else {
        this.currentHour.high = Math.max(this.currentHour.high, candle.high);
        this.currentHour.low = Math.min(this.currentHour.low, candle.low);
        this.currentHour.close = candle.close;
        this.currentHour.volume += candle.volume;
      }
    }
  }

  updateTrend(candles: readonly Candle[], closedCount: number) {
    const fresh = candles.slice(this.fedTrendCount, closedCount);
    this.trend.update(fresh);
    this.fedTrendCount += fresh.length;
  }

  updateTrendFromShort() {
    const fresh = this.aggregate.slice(this.fedTrendCount);
    this.trend.update(fresh);
    this.fedTrendCount += fresh.length;
  }

  closedHourlyCount(currentTime: number) {
    return this.aggregate.filter((candle) => candle.time + 60 * 60_000 <= currentTime).length;
  }
}

function closedHourlyCount(candles: readonly Candle[], currentTime: number): number {
  let low = 0;
  let high = candles.length;

  while (low < high) {
    const middle = (low + high) >> 1;

    if (candles[middle]!.time + 60 * 60_000 <= currentTime)
      low = middle + 1;

    else high = middle;
  }
  return low;
}

export function aggregateCandles(candles: readonly Candle[], durationMs: number): Candle[] {
  const result: Candle[] = [];
  for (const candle of candles) {
    const bucket = Math.floor(candle.time / durationMs) * durationMs;
    const previous = result.at(-1);
    if (!previous || previous.time !== bucket) {
      result.push({ ...candle, time: bucket });
    } else {
      previous.high = Math.max(previous.high, candle.high);
      previous.low = Math.min(previous.low, candle.low);
      previous.close = candle.close;
      previous.volume += candle.volume;
    }
  }
  return result;
}

export class CandleBuilder {
  private current?: Candle;
  private readonly durationMs: number;
  private lastTickTime = -Infinity;

  constructor(durationMs: number) {
    if (!Number.isInteger(durationMs) || durationMs <= 0)
      throw new Error("Candle duration must be a positive integer");

    this.durationMs = durationMs;
  }

  onTick(price: number, time: number): Candle | undefined {
    if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(time) || time < this.lastTickTime)
      return undefined;

    this.lastTickTime = time;

    const bucket = Math.floor(time / this.durationMs) * this.durationMs;

    if (!this.current) {
      this.current = { time: bucket, open: price, high: price, low: price, close: price, volume: 0 };
      return undefined;
    }

    if (bucket < this.current.time)
      return undefined;

    if (bucket === this.current.time) {
      this.current.high = Math.max(this.current.high, price);
      this.current.low = Math.min(this.current.low, price);
      this.current.close = price;
      return undefined;
    }

    const closed = this.current;
    this.current = { time: bucket, open: price, high: price, low: price, close: price, volume: 0 };
    return closed;
  }

  get formingCandle(): Candle | undefined {
    return this.current ? { ...this.current } : undefined;
  }
}