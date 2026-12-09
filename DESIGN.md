# Design notes

## Data and decision flow

`TradingEngine` is the boundary between inputs and strategy decisions. It accepts finalized candles from history and finalized candles built from live ticks. The live path writes each finalized candle into SQLite for later export and replay; it does not persist every raw tick. The EMA/RSI strategy keeps per-symbol indicator state and consumes candles in timestamp order. It only feeds hourly candles whose `time + 1 hour` is at or before the current 15-minute candle timestamp into the trend indicators. An unfinished hourly candle must not affect a decision.

The backtest stores each candle's signal as pending. At timestamp N+1 it executes that signal at N+1's open. Position sizing uses current opens and earlier marks; the current candle's close is applied to marks only after its execution and signal processing. Stops and targets are evaluated from later candles, never the entry candle. Same-candle stop and target ambiguity resolves conservatively to the stop.

## Fill and accounting model

`simulateMarketFill` is shared by backtest and paper trading. It applies adverse configured slippage and latency impact, computes fees on each filled level, and can cap consumed order book quantity by a participation factor. If depth is absent or stale, it uses the configured slippage fallback. Partial fills preserve requested, filled, and remaining quantity separately. Historical tests do not have historical order books, so depth replay is not represented in backtest results.

Backtest trade net PnL is gross price PnL less entry and exit fees. Cash changes by the actual buy cost and sell proceeds after fees. A market position is sized from risk distance and capped allocation, then rejected if cash cannot fund the fee-inclusive cost. The model does not include taxes, exchange minimum-size rules, funding, or all exchange fee tiers.

## Risk and persistence

Entry risk is checked before new orders for kill switch, stale data, daily loss, open-position count, and exposure. The paper and live accounts use separate position and cash state. Daily halt state is persisted by mode and UTC day. The current kill switch is a startup configuration flag; an operator cannot flip it through the running dashboard.

Live order intent is inserted under a unique client order ID before network submission. The state reducer prevents terminal orders from reverting. Reconciliation queries pending client IDs after startup/reconnect. Cumulative fill progress is persisted as `applied_quantity`; on restart, only the newly reported fill delta changes local holdings. This is idempotency for the bot's recorded order events, not full reconciliation of all exchange balances or manual orders.

## Backtest selection and reporting

Walk-forward selection truncates training inputs before each test window, chooses parameters only from that prefix, and evaluates the chosen parameters on later candles. The strategy return and equal-weight buy-and-hold return are both reported after the configured fee/slippage model. Results are only meaningful for the exact candle data, market set, parameters, and execution assumptions used to generate them. No performance claim should be made from synthetic test fixtures.

## Validation scope

The automated suite covers frozen legacy trade parity, recorded-vs-streamed trade parity, next-open execution, closed hourly trend data, future-window isolation, PnL reconciliation, partial-fill bounds and costs, risk rejection, duplicate client IDs, and restart recovery of cumulative partial fills. It does not establish profitability, production availability, or real-account order safety. Real exchange execution has not been validated against an account.
