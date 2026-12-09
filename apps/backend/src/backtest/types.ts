export interface Trade {
  symbol: string;
  entryTime: number;
  exitTime: number;
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  pnl: number;
  grossPnl?: number;
  entryFee?: number;
  exitFee?: number;
  reason: string;
}

export interface WalkForwardFold {
  index: number;
  trainStart: number;
  testStart: number;
  testEnd: number;
  selected: { fastEMA: number; slowEMA: number; rsiMin: number };
  trainingReturn: number;
  strategyReturn: number;
  buyAndHoldReturn: number;
  maxDrawdown: number;
  trades: number;
  sharpeRatio: number;
  winRate: number;
  profitFactor: number;
}

export interface WalkForwardReport {
  folds: WalkForwardFold[];
  totalStrategyReturn: number;
  totalBuyAndHoldReturn: number;
}

import type { Candle } from "../domain/types";

export interface Position {
  symbol: string;
  quantity: number;
  entryPrice: number;
  entryFee: number;
  stopLoss: number;
  takeProfit: number;
  entryTime: number;
}

export interface Market {
  symbol: string;
  candles15m: Candle[];
  candles1h: Candle[];
}

export interface BacktestConfig {
  initialCapital: number;
  riskPerTrade: number;
  maxPositionPercent: number;
  stopLossPercent: number;
  takeProfitPercent: number;
  feePercent: number;
  slippagePercent: number;
  latencyMs: number;
  latencySlippagePerSecond: number;
  maxBookParticipation: number;
  dailyLossLimit: number;
  maxConcurrentPositions: number;
  fastEMA: number;
  slowEMA: number;
  rsiPeriod: number;
  rsiMin: number;
  rsiMax: number;
  startTime?: number;
}

export interface TearSheetData {
  title: string;
  runId?: string;
  metrics: Record<string, number | string>;
  buyAndHoldReturn: number;
  equity: Array<{ time: number; equity: number }>;
  trades: Trade[];
}
