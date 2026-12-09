import type { Market } from "./types";
import { simulateMarketFill } from "../execution/fills.js";
import type { FillModel } from "../execution/types";

export function buyAndHoldReturn(markets: Market[], model: FillModel, startTime?: number, endTime?: number): number {
  const returns = markets.flatMap((market) => {
    const candles = market.candles15m.filter(
      (candle) =>
        (startTime === undefined || candle.time >= startTime) && (endTime === undefined || candle.time < endTime),
    );
    
    const first = candles[0];
    const last = candles.at(-1);

    if (!first || !last) 
      return [];

    const entry = simulateMarketFill("BUY", first.open, 1, model);
    const exit = simulateMarketFill("SELL", last.close, 1, model);
    const cost = entry.quoteAmount + entry.fee;
    const proceeds = exit.quoteAmount - exit.fee;

    return cost > 0 ? [(proceeds / cost - 1) * 100] : [];
  });

  return returns.length ? returns.reduce((sum, value) => sum + value, 0) / returns.length : 0;
}
