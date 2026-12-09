export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type OrderState = "NEW" | "ACKED" | "PARTIAL" | "FILLED" | "CANCELLED" | "REJECTED" | "UNKNOWN";

export interface RiskSnapshot {
  killSwitch: boolean;
  dailyLossLimit: number;
  dailyPnl: number;
  stale: boolean;
  openPositions: number;
  maxConcurrentPositions: number;
  currentExposure: number;
  proposedExposure: number;
  equity: number;
  maxPositionPercent: number;
}

export type RiskRejection = "KILL_SWITCH" | "STALE_DATA" | "DAILY_LOSS_LIMIT" | "MAX_OPEN_POSITIONS" | "MAX_EXPOSURE";
export interface RiskPolicy {
  dailyLossLimit: number;
  maxConcurrentPositions: number;
  maxPositionPercent: number;
}
export interface RiskReading {
  killSwitch: boolean;
  stale: boolean;
  dailyPnl: number;
  openPositions: number;
  currentExposure: number;
  proposedExposure: number;
  equity: number;
}
