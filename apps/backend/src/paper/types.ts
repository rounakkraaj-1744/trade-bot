import type { Direction as MarketDirection, Signal as StrategySignal } from "../strategy/types";

export type Signal = StrategySignal | "WAITING DATA";
export type Direction = MarketDirection;

export interface Position {
  entryPrice: number;
  quantity: number;
  investedAmount: number;
  openedAt: string;
}

export interface Trade {
  coin: string;
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  investedAmount: number;
  saleProceeds: number;
  realizedPnL: number;
  openedAt: string;
  closedAt: string;
}

export interface DashboardSnapshot {
  mode: "PAPER" | "LIVE";
  quote: string;
  currencySymbol: string;
  strategy: string;
  marketStatus: string;
  accountStatus: string;
  privateSocketStatus: string;
  marketError: string;
  accountError: string;
  initialBalance: number;
  availableBalance: number;
  invested: number;
  marketValue: number;
  portfolioValue: number;
  realizedPnL: number;
  unrealizedPnL: number;
  openPositions: number;
  totalTrades: number;
  wins: number;
  losses: number;
  breakeven: number;
  winRate: number;
  grossProfit: number;
  grossLoss: number;
  averageWin: number;
  averageLoss: number;
  bestTrade: number;
  worstTrade: number;
  markets: Array<{ symbol: string; price?: number; direction: Direction; fastEma?: number; slowEma?: number; signal: Signal; orderStatus: string; updatedAt: string }>;
  positions: Array<{ symbol: string; quantity: number; entryPrice: number; currentPrice: number; invested: number; marketValue: number; pnl: number; pnlPercent: number; openedAt: string }>;
  trades: Trade[];
  balances: Array<{ currency: string; balance: number; locked_balance: number }>;
  equity: number[];
  events: Array<{ time: string; level: "INFO" | "WARN" | "ERROR" | "TRADE"; message: string }>;
}
