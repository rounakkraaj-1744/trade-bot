export interface Indicators {
  emaFast: number[];
  emaSlow: number[];
  rsi: number[];
}

export interface IndicatorConfig {
  fastEMA: number;
  slowEMA: number;
  rsiPeriod: number;
}
