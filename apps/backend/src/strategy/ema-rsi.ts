import type { Candle } from "../domain/types";
import type { IndicatorConfig } from "../indicators/types";
import { EmaRsiStrategy } from "./strategy.js";
import type { Signal } from "./types";

const DEFAULT_SETTINGS: IndicatorConfig & { rsiMin: number; rsiMax: number } = {
  fastEMA: 9,
  slowEMA: 21,
  rsiPeriod: 14,
  rsiMin: 50,
  rsiMax: 68,
};

export function getSignal(candles15m: Candle[], candles1h: Candle[], index: number, hasPosition: boolean, settings: IndicatorConfig & { rsiMin: number; rsiMax: number } = DEFAULT_SETTINGS): Signal {
  if (index < 0 || index >= candles15m.length) return "HOLD";
  return new EmaRsiStrategy(settings).onCandle(candles15m.slice(0, index + 1), {
    hasPosition,
    trendCandles: candles1h,
  });
}