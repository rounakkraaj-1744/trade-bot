import type { FillModel, OrderBookSnapshot, SimulatedFill } from "./types";

export type { OrderBookSnapshot } from "./types";

export function simulateMarketFill(side: "BUY" | "SELL",referencePrice: number,quantity: number,model: FillModel,options: { book?: OrderBookSnapshot; now?: number; maxBookAgeMs?: number } = {},): SimulatedFill {
  const latencyMs = model.latencyMs ?? 0;
  const latencyImpact = ((model.latencySlippagePerSecond ?? 0) * latencyMs) / 1000;
  const participation = model.maxBookParticipation ?? 1;

  if ( ![referencePrice, quantity, model.feePercent, model.slippagePercent, latencyMs, latencyImpact, participation].every(Number.isFinite,) || referencePrice <= 0 || quantity <= 0 || model.feePercent < 0 || model.slippagePercent < 0 || model.slippagePercent >= 1 || latencyMs < 0 || latencyImpact < 0 || model.slippagePercent + latencyImpact >= 1 || participation <= 0 || participation > 1) {
    throw new Error("Invalid fill inputs");
  }

  const freshBook = options.book && Number.isFinite(options.book.observedAt) && (options.now === undefined || (Number.isFinite(options.now) && options.now >= options.book.observedAt && options.now - options.book.observedAt <= (options.maxBookAgeMs ?? 5_000)));
  const levels = freshBook ? [...(side === "BUY" ? options.book!.asks : options.book!.bids)].sort((a, b) => side === "BUY" ? a.price - b.price : b.price - a.price, ) : [];

  const fills: SimulatedFill["fills"] = [];
  let remainingQuantity = quantity;
  const adverseMultiplier = 1 + (side === "BUY" ? 1 : -1) * (model.slippagePercent + latencyImpact);

  if (levels.length) {
    for (const level of levels) {
      if (remainingQuantity <= 1e-12)
        break;

      if (!Number.isFinite(level.price) || !Number.isFinite(level.quantity) || level.price <= 0 || level.quantity <= 0)
        continue;

      const filled = Math.min(remainingQuantity, level.quantity * participation);
      const price = level.price * adverseMultiplier;

      fills.push({ price, quantity: filled, fee: price * filled * model.feePercent });
      remainingQuantity -= filled;
    }
  } else {
    const price = referencePrice * adverseMultiplier;
    fills.push({ price, quantity, fee: price * quantity * model.feePercent });
    remainingQuantity = 0;
  }

  const filledQuantity = quantity - remainingQuantity;
  const quoteAmount = fills.reduce((sum, fill) => sum + fill.price * fill.quantity, 0);
  const fee = fills.reduce((sum, fill) => sum + fill.fee, 0);

  return {
    price: filledQuantity ? quoteAmount / filledQuantity : 0,
    fee,
    quantity: filledQuantity,
    quoteAmount,
    requestedQuantity: quantity,
    remainingQuantity,
    status: remainingQuantity > 1e-12 ? "PARTIAL" : "FILLED",
    fills,
  };
}

export function buyQuantityForBudget(budget: number, referencePrice: number, model: FillModel): number {
  if (![budget, referencePrice, model.feePercent, model.slippagePercent].every(Number.isFinite) || budget <= 0 || referencePrice <= 0 || model.feePercent < 0 || model.slippagePercent < 0 || model.slippagePercent >= 1 )
    throw new Error("Invalid budgeted fill inputs");

  const adverseImpact = model.slippagePercent + ((model.latencySlippagePerSecond ?? 0) * (model.latencyMs ?? 0)) / 1000;

  if (!Number.isFinite(adverseImpact) || adverseImpact < 0 || adverseImpact >= 1)
    throw new Error("Invalid latency fill impact");

  return budget / (referencePrice * (1 + adverseImpact) * (1 + model.feePercent));
}