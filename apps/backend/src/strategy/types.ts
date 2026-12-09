import type { Candle } from "../domain/types";

export type TradingSignal = "BUY" | "SELL" | "HOLD";
export type Signal = TradingSignal;
export type Direction = "NEW" | "UP" | "DOWN" | "SAME";

export interface StrategyContext {
  symbol?: string;
  hasPosition: boolean;
  trendCandles?: readonly Candle[];
}

export interface Strategy {
  readonly name: string;
  onCandle(candles: readonly Candle[], context: StrategyContext): TradingSignal;
  onTick?(price: number, time: number, context: StrategyContext): TradingSignal;
  onGap?(symbol: string): void;
}
