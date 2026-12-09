import type { Candle } from "../domain/types";
import type { TradingSignal } from "../strategy/types";

export interface EngineDecision {
  symbol: string;
  signal: TradingSignal;
  candle: Candle;
  referencePrice: number;
  time: number;
}
