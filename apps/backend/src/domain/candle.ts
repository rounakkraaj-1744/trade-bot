import type { Candle } from "./types";

export function isValidCandle(candle: Candle): boolean {
  return (
    [candle.time, candle.open, candle.high, candle.low, candle.close, candle.volume].every(Number.isFinite) &&
    candle.open > 0 &&
    candle.close > 0 &&
    candle.low > 0 &&
    candle.high >= Math.max(candle.open, candle.close) &&
    candle.low <= Math.min(candle.open, candle.close) &&
    candle.volume >= 0
  );
}
