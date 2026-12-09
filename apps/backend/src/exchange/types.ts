export interface CoinDcxBalance {
  currency: string;
  balance: number;
  locked_balance: number;
}

export interface CreateSpotOrder {
  side: "buy" | "sell";
  market: string;
  quantity: number;
  type?: "market_order" | "limit_order";
  price?: number;
  clientOrderId?: string;
}

export interface SpotMarketDetails {
  coindcx_name: string;
  target_currency_precision: number;
  min_quantity: number;
  max_quantity: number;
  max_quantity_market?: number;
  min_market_orders_qty?: number;
  min_notional?: number;
  step?: number;
  status: string;
  order_types: string[];
}

export interface PrivateAccountEvents {
  onBalance: (data: unknown) => void;
  onOrder: (data: unknown) => void;
  onTrade: (data: unknown) => void;
  onStatus: (status: string) => void;
}
