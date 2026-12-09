# CoinDCX Trading Bot

A TypeScript/Bun trading system that feeds the same candle-based EMA/RSI strategy and execution model from recorded history and a live market stream, with separate paper and explicitly gated exchange order paths. It includes risk checks, durable order reconciliation, backtests, walk-forward reports, and a browser replay that runs the project engine. It is an engineering and research project; no profitability or real-account safety claim is made.

## Architecture

```mermaid
flowchart LR
  H[CoinDCX historical candles] --> N[Closed candle stream]
  T[CoinDCX 1 second ticker] --> A[15 minute candle aggregator]
  A --> N
  N --> S[EMA crossover + RSI + hourly trend strategy]
  S --> R[Risk checks]
  R --> X{Execution adapter}
  X -->|Backtest| B[Simulated fills + metrics]
  X -->|Paper| P[Simulated fills + SQLite]
  X -->|Live, explicitly enabled| L[CoinDCX order API]
  L --> O[Order status stream + REST reconciliation]
  B --> D[(SQLite)]
  P --> D
  O --> D
```

Backtests use closed 15-minute candles and a closed 1-hour trend confirmation. The live feed is aggregated into finalized 15-minute candles and signals are evaluated only at candle boundaries. Backtest and paper fills share a fee/slippage model. The current fill model is an approximation and does not model order-book depth or market impact.

## Requirements

- Bun 1.2.17
- Docker Compose (optional)
- CoinDCX API credentials only for account balances/private updates or explicitly enabled live trading

## Run locally

```sh
bun install
cp apps/backend/.env.example apps/backend/.env
bun run --cwd apps/backend start
```

The default starts the terminal dashboard in paper mode. Set markets, quote currency, and risk parameters in `apps/backend/.env`. Never commit API credentials.

### Commands

Run from the backend directory:

```sh
bun run index.ts paper
bun run index.ts download --days 180
bun run index.ts backtest
bun run index.ts walk-forward walk-forward.html
bun run index.ts tearsheet tearsheet.html
bun run index.ts report
bun run index.ts status
bun run index.ts export trades.csv
bun run index.ts export-candles BTCUSDT candles.csv
```

Historical data supports BTCINR, ETHINR and the configured USDT pairs (BTC, ETH, SOL, XRP, BNB, AVAX, LINK). Data is stored in SQLite. Backtest output includes strategy metrics, an equal-weight buy-and-hold comparison, a chronological holdout and an HTML tear sheet. `walk-forward` selects EMA/RSI parameters from prior training data for sequential test windows and produces per-fold metrics plus a buy-and-hold comparison. `tearsheet` rebuilds HTML for the latest stored backtest. `export-candles` writes recorded candles for browser replay.

## Replay demo and results

There is no public replay URL or demo GIF published from this checkout yet. Run the browser replay locally using the steps below. Reports are data-dependent; this repository does not include personal or market CSV files, and no representative live-data run was produced for this change.

| Measure                        | Result                                            | Caveat                                                        |
| ------------------------------ | ------------------------------------------------- | ------------------------------------------------------------- |
| Legacy backtest trade parity   | Automated deterministic fixture passes            | Proves refactor parity on that fixture only                   |
| Streamed vs recorded decisions | Automated identical trades and ending equity test | Uses deterministic synthetic ticks, not multi-day market data |
| Strategy vs buy-and-hold       | Not reported for a real dataset                   | Generate via `backtest` or `walk-forward` on your chosen data |
| Live account orders            | Not tested                                        | No real order was submitted                                   |

### Browser replay

Export recorded 15-minute candles, bundle the actual engine for the browser, and serve the static demo:

```sh
bun run --cwd apps/backend index.ts export-candles BTCUSDT candles.csv
bun run replay:build
python3 -m http.server 8000 --directory apps/web-replay
```

Open `http://localhost:8000`, select `candles.csv`, and run the replay. The browser uses the same `TradingEngine`, EMA/RSI strategy, and fill simulator as the backend; it does not send orders.

## Configuration highlights

See [`apps/backend/.env.example`](apps/backend/.env.example) for the full list.

| Setting                                        | Default             | Purpose                                                                                 |
| ---------------------------------------------- | ------------------- | --------------------------------------------------------------------------------------- |
| `TRADING_PAIRS`                                | seven USDT markets  | Markets the live ticker path follows and history downloader can request                 |
| `FAST_EMA_PERIOD` / `SLOW_EMA_PERIOD`          | 9 / 21              | Crossover periods                                                                       |
| `RSI_PERIOD`, `RSI_MIN`, `RSI_MAX`             | 14, 50, 68          | Entry filter                                                                             |
| `LIVE_CANDLE_MINUTES`                          | 15                  | Live aggregation timeframe; keep at 15 minutes to match backtests                       |
| `PAPER_FEE_PERCENT` / `PAPER_SLIPPAGE_PERCENT` | 0.002 / 0.001       | Simulated trading costs                                                                 |
| `SIMULATED_LATENCY_MS`                         | 250                 | Simulated arrival delay, represented through adverse latency slippage                   |
| `LATENCY_SLIPPAGE_PER_SECOND`                  | 0.0001              | Additional adverse price impact per second of simulated latency                         |
| `MAX_BOOK_PARTICIPATION`                       | 0.25                | Maximum fraction consumed at each displayed book level                                  |
| `RISK_PER_TRADE`, `MAX_POSITION_PERCENT`       | 0.005 / 0.30        | Backtest sizing and exposure constraints                                                |
| `DAILY_LOSS_LIMIT`                             | 100                 | Halt new entries after daily equity drawdown or realized loss reaches this quote amount |
| `STALE_DATA_SECONDS`                           | 10                  | Halt new entries when market data is stale                                              |
| `KILL_SWITCH`                                  | false               | Block order execution at process startup                                                |
| `LIVE_TRADING`                                 | false               | Enable CoinDCX order submission path                                                    |
| `LIVE_ORDERS_PER_RUN_LIMIT`                    | 0                   | Required positive per-process order cap for live submissions                            |
| `DATABASE_PATH`                                | `./data/trading.db` | SQLite file path                                                                         |

`KILL_SWITCH` is read at startup; restart the process to change it. Paper and live state are stored in separate SQLite tables. Live position accounting only tracks positions created by this bot.

When live mode is enabled, startup requires API credentials, a positive `LIVE_ORDERS_PER_RUN_LIMIT`, and `PAPER_TRADING=true` because both modes use the same guarded loop. Create a dedicated exchange API key with read/spot-trade permissions only and keep withdrawals disabled in the exchange account. Boolean safety settings accept only literal `true` or `false`.

The market socket reconnects with bounded exponential delay and jitter, then resubscribes to ticker and depth channels. Long candle gaps discard incomplete candles and reset indicator warmup. Stale feeds halt entries and raise a dashboard event. On SIGINT/SIGTERM, the process persists local state and marks unresolved live intents `UNKNOWN` for startup reconciliation.

The candle-engine paper account uses `engine_paper_*` tables. Existing tick-SMA balances and positions remain in legacy `sma_paper_*` tables and are not imported into the new strategy account.

## Docker deployment (paper mode)

```sh
docker compose up -d --build
docker compose logs -f trading-bot
docker compose down
```

Compose uses application defaults, does not load `apps/backend/.env`, pins order placement off, and persists the SQLite directory on the host. To change runtime settings, edit the Compose `environment` section; API credentials are intentionally not forwarded. The included Compose file is a single-host paper deployment, not a production high-availability setup. Monitor restarts and disk space, back up the database, and do not remove the live-mode overrides casually.

## CI and checks

GitHub Actions installs the pinned Bun version, installs from the frozen lockfile, runs backend typechecking and tests, then builds the Docker image. Run the same checks locally:

```sh
bun run --cwd apps/backend typecheck
bun run --cwd apps/backend test
bun run test:replay
bun run replay:build
docker build -t trading-bot:local .
```

## Live trading status and limitations

Live exchange order execution has **not been validated against a real account or at scale**. This repository’s work did not submit a real order. Verify API permissions, market minimums, order status payloads, and reconciliation with a safe exchange environment before considering live use.

Backtest performance is not reported here as a general result. Compare the strategy with the report's fee-adjusted buy-and-hold baseline on the same market and date range; if the strategy return is lower, report that result plainly. Backtests use assumed costs and cannot prove live profitability.

Order intents use a client order ID and persist NEW/ACKED/PARTIAL/FILLED/CANCELLED/REJECTED/UNKNOWN states. On startup and private-stream reconnect, pending client IDs are queried through CoinDCX order status. Reconciliation is per intent; local holdings are not reconciled against all exchange balances or unrelated/manual orders. Unknown outcomes stay pending to avoid blind duplicate submissions.

Other known limits: historical backtests do not have historical order-book snapshots, so they use latency and slippage assumptions rather than depth replay. Paper mode uses recent streamed depth when available and falls back to configured slippage when the book is missing or stale. Fees in live trade accounting may differ from actual exchange fees, and there is no interactive in-process kill switch. Walk-forward parameter selection remains exploratory, not a performance guarantee.

See [DESIGN.md](DESIGN.md) for the engine timing, fill accounting, risk gates, order persistence, and validation assumptions.
