import type { OrderState } from "../domain/types";

export interface OrderIntentInput {
  clientOrderId: string;
  symbol: string;
  side: "buy" | "sell";
  quantity: number;
  state: OrderState;
  exchangeOrderId?: string;
}

export interface PersistedOrderIntent {
  clientOrderId: string;
  symbol: string;
  side: "buy" | "sell";
  quantity: number;
  state: OrderState;
  orderId?: string;
  appliedQuantity: number;
}

export interface BacktestTrade {
  symbol: string; entryTime: number; exitTime: number; entryPrice: number;
  exitPrice: number; quantity: number; pnl: number; reason: string;
}

export interface BacktestResult {
  initialCapital: number; finalEquity: number; totalReturn: number; maxDrawdown: number;
  totalTrades: number;
  metrics: { sharpeRatio: number; winRate: number; profitFactor: number };
  trades: BacktestTrade[];
  tradeFees: Map<string, { entryFee: number; exitFee: number }>;
  equityCurve: Array<{ time: number; cash: number; equity: number; realizedPnL: number; unrealizedPnL: number }>;
}

export interface PaperState {
  initialCapital: number; configJson: string | null; cash: number; realizedPnL: number;
  positions: Array<{ symbol: string; quantity: number; entryPrice: number; entryFee: number; stopLoss: number; takeProfit: number; entryTime: number }>;
  dailyPnL: Array<{ day: string; pnl: number; halted: boolean }>;
  dailyStarts: Array<{ day: string; equity: number }>;
  lastEquity: number;
  cursors: Array<{ symbol: string; time: number }>;
  trades: Array<{ symbol: string; entryTime: number; exitTime: number; entryPrice: number; exitPrice: number; quantity: number; entryFee: number; exitFee: number; pnl: number; reason: string }>;
}