import { describe, expect, test } from "bun:test";
import { buyQuantityForBudget, simulateMarketFill } from "./fills.js";

describe("shared simulated fills", () => {
  test("applies adverse slippage and fees to both sides", () => {
    const buy = simulateMarketFill("BUY", 100, 2, { feePercent: 0.01, slippagePercent: 0.02 });
    expect(buy.price).toBeCloseTo(102);
    expect(buy.fee).toBeCloseTo(2.04);
    const sell = simulateMarketFill("SELL", 100, 2, { feePercent: 0.01, slippagePercent: 0.02 });
    expect(sell.price).toBeCloseTo(98);
    expect(sell.fee).toBeCloseTo(1.96);
  });

  test("keeps a budgeted buy within budget after fee and slippage", () => {
    const model = { feePercent: 0.01, slippagePercent: 0.02 };
    const quantity = buyQuantityForBudget(100, 50, model);
    const fill = simulateMarketFill("BUY", 50, quantity, model);
    expect(fill.quoteAmount + fill.fee).toBeCloseTo(100);
  });

  test("walks ask depth and reports a partial fill with latency impact", () => {
    const fill = simulateMarketFill(
      "BUY",
      100,
      3,
      {
        feePercent: 0,
        slippagePercent: 0,
        latencyMs: 1_000,
        latencySlippagePerSecond: 0.01,
        maxBookParticipation: 0.5,
      },
      {
        now: 1_100,
        book: {
          observedAt: 1_000,
          bids: [],
          asks: [
            { price: 100, quantity: 2 },
            { price: 101, quantity: 2 },
          ],
        },
      },
    );
    expect(fill.status).toBe("PARTIAL");
    expect(fill.quantity).toBe(2);
    expect(fill.remainingQuantity).toBe(1);
    expect(fill.fills[0]?.price).toBeCloseTo(101);
    expect(fill.fills[1]?.price).toBeCloseTo(102.01);
    expect(fill.quantity).toBeLessThanOrEqual(fill.requestedQuantity);
    expect(fill.quantity + fill.remainingQuantity).toBeCloseTo(fill.requestedQuantity);
    expect(fill.fee).toBeCloseTo(fill.fills.reduce((sum, part) => sum + part.fee, 0));
    expect(fill.fills.reduce((sum, part) => sum + part.quantity, 0)).toBeCloseTo(fill.quantity);
  });

  test("falls back from stale book data to the configured conservative fill", () => {
    const fill = simulateMarketFill(
      "SELL",
      100,
      1,
      { feePercent: 0, slippagePercent: 0.02 },
      {
        now: 10_000,
        maxBookAgeMs: 1_000,
        book: { observedAt: 1, bids: [{ price: 120, quantity: 100 }], asks: [] },
      },
    );
    expect(fill.status).toBe("FILLED");
    expect(fill.price).toBeCloseTo(98);
  });
});
