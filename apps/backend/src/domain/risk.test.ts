import { describe, expect, test } from "bun:test";
import { checkEntryRisk, submitWithEntryRisk } from "./risk.js";
import type { RiskReading } from "./types";

const allowed: RiskReading = {
  killSwitch: false,
  dailyPnl: 0,
  stale: false,
  openPositions: 0,
  currentExposure: 0,
  proposedExposure: 50,
  equity: 1_000,
};
const policy = { dailyLossLimit: 100, maxConcurrentPositions: 2, maxPositionPercent: 0.3 };

describe("entry risk gate", () => {
  test("daily loss limit halts new orders", () => {
    expect(checkEntryRisk({ ...allowed, dailyPnl: -100 }, policy)).toBe("DAILY_LOSS_LIMIT");
  });
  test("kill switch blocks every entry", () => {
    expect(checkEntryRisk({ ...allowed, killSwitch: true }, policy)).toBe("KILL_SWITCH");
  });
  test("kill switch and daily loss stop the live submission callback", () => {
    let submissions = 0;
    expect(submitWithEntryRisk({ ...allowed, killSwitch: true }, policy, () => submissions++)).toBe("KILL_SWITCH");
    expect(submitWithEntryRisk({ ...allowed, dailyPnl: -100 }, policy, () => submissions++)).toBe("DAILY_LOSS_LIMIT");
    expect(submissions).toBe(0);
    expect(submitWithEntryRisk(allowed, policy, () => submissions++)).toBeUndefined();
    expect(submissions).toBe(1);
  });
  test("stale data, max positions, and exposure all block entries", () => {
    expect(checkEntryRisk({ ...allowed, stale: true }, policy)).toBe("STALE_DATA");
    expect(checkEntryRisk({ ...allowed, openPositions: 2 }, policy)).toBe("MAX_OPEN_POSITIONS");
    expect(checkEntryRisk({ ...allowed, currentExposure: 550, proposedExposure: 100 }, policy)).toBe("MAX_EXPOSURE");
  });
});
