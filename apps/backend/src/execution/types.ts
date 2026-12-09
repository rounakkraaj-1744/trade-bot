export interface FillModel {
  feePercent: number;
  slippagePercent: number;
  latencyMs?: number;
  latencySlippagePerSecond?: number;
  maxBookParticipation?: number;
}

export interface OrderBookSnapshot {
  observedAt: number;
  bids: Array<{ price: number; quantity: number }>;
  asks: Array<{ price: number; quantity: number }>;
}

export interface SimulatedFill {
  price: number;
  fee: number;
  quantity: number;
  quoteAmount: number;
  requestedQuantity: number;
  remainingQuantity: number;
  status: "FILLED" | "PARTIAL";
  fills: Array<{ price: number; quantity: number; fee: number }>;
}
