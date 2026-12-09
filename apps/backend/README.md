# Backend

The backend CLI and trading engine are documented in the [repository README](../../README.md).

From this directory:

```sh
bun run index.ts paper
bun run index.ts download --days 180
bun run index.ts backtest
bun run index.ts report
bun run index.ts status
bun run index.ts export trades.csv
```

Paper mode is the default. Live order submission requires both `LIVE_TRADING=true` and a positive `LIVE_ORDERS_PER_RUN_LIMIT`; see the root README for risk settings and the current live-trading limitations.
