import { describe, expect, test } from "bun:test";
import { replayCsv } from "./replay.js";

describe("browser replay", () => {
  test("replays uploaded candle CSV through the shared engine", () => {
    const rows = ["time,open,high,low,close,volume"];
    for (let index = 0; index < 120; index++) {
      const close = 100 + Math.sin(index / 7) * 4 + index * 0.02;
      rows.push(`${index * 900_000},${close},${close + 1},${close - 1},${close},1`);
    }
    const result = replayCsv(rows.join("\n"));
    expect(result.candles).toHaveLength(120);
    expect(result.initialCapital).toBe(5_000);
    expect(Number.isFinite(result.finalEquity)).toBe(true);
  });

  test("rejects malformed CSV inputs with a useful error", () => {
    expect(() => replayCsv("time,close\n1,2")).toThrow("Missing CSV column");
  });
});
