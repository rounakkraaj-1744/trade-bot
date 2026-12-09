import type { Candle } from "../domain/types";
import { isValidCandle } from "../domain/candle.js";
import { CandleBuilder } from "../strategy/strategy.js";
import type { Strategy, StrategyContext, TradingSignal } from "../strategy/types";
import type { EngineDecision } from "./types";

export class TradingEngine {
  private readonly strategy: Strategy;
  private readonly candleDurationMs: number;
  private readonly builders = new Map<string, CandleBuilder>();
  private readonly history = new Map<string, Candle[]>();
  private readonly lastTickAt = new Map<string, number>();

  constructor(strategy: Strategy, candleDurationMs: number) {
    if (!Number.isInteger(candleDurationMs) || candleDurationMs <= 0)
      throw new Error("Candle duration must be a positive integer");

    this.strategy = strategy;
    this.candleDurationMs = candleDurationMs;
  }

  onCandle(symbol: string, candle: Candle, context: StrategyContext): EngineDecision {
    if (!symbol.trim() || !isValidCandle(candle))
      throw new Error(`Invalid candle input for ${symbol || "unknown market"}`);

    const candles = this.history.get(symbol) ?? [];

    if (candles.length && candle.time <= candles[candles.length - 1]!.time) {
      throw new Error(`Non-increasing candle timestamp for ${symbol}`);
    }

    candles.push(candle);

    if (candles.length > 5_000) candles.shift();

    this.history.set(symbol, candles);

    const signal = this.strategy.onCandle(candles, { ...context, symbol });
    return {
      symbol,
      signal,
      candle,
      referencePrice: candle.close,
      time: candle.time + this.candleDurationMs,
    };
  }

  onTick(symbol: string, price: number, time: number, context: StrategyContext): EngineDecision | undefined {
    const previousTick = this.lastTickAt.get(symbol);
    if (previousTick !== undefined && time - previousTick > this.candleDurationMs) {
      const restarted = new CandleBuilder(this.candleDurationMs);
      this.builders.set(symbol, restarted);
      this.history.delete(symbol);
      this.strategy.onGap?.(symbol);
      this.lastTickAt.set(symbol, time);
      restarted.onTick(price, time);
      return undefined;
    }
    let builder = this.builders.get(symbol);

    if (!builder) {
      builder = new CandleBuilder(this.candleDurationMs);
      this.builders.set(symbol, builder);
    }

    const closed = builder.onTick(price, time);
    if (Number.isFinite(price) && price > 0 && Number.isFinite(time) && time >= (previousTick ?? -Infinity))
      this.lastTickAt.set(symbol, time);

    return closed ? this.onCandle(symbol, closed, context) : undefined;
  }

  getHistory(symbol: string): readonly Candle[] {
    return this.history.get(symbol) ?? [];
  }
}
