import type { RiskPolicy, RiskReading, RiskRejection, RiskSnapshot } from "./types";

export function riskRejection(snapshot: RiskSnapshot): RiskRejection | undefined {
  if (snapshot.killSwitch) return "KILL_SWITCH";
  if (snapshot.stale) return "STALE_DATA";
  if (snapshot.dailyPnl <= -snapshot.dailyLossLimit) return "DAILY_LOSS_LIMIT";
  if (snapshot.openPositions >= snapshot.maxConcurrentPositions) return "MAX_OPEN_POSITIONS";
  if (
    snapshot.currentExposure + snapshot.proposedExposure >
    snapshot.equity * snapshot.maxPositionPercent * snapshot.maxConcurrentPositions
  )
    return "MAX_EXPOSURE";
  return undefined;
}

export function checkEntryRisk(reading: RiskReading, policy: RiskPolicy): RiskRejection | undefined {
  return riskRejection({ ...reading, ...policy });
}

/** Execute an order callback only after the exact live entry gate accepts it. */
export function submitWithEntryRisk(reading: RiskReading, policy: RiskPolicy, submit: () => void): RiskRejection | undefined {
  const rejection = checkEntryRisk(reading, policy);
  if (!rejection) submit();
  return rejection;
}
