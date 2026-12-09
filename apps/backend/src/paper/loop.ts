import io from "socket.io-client";
import axios from "axios";
import { config } from "../config/index.js";
import { db } from "../persistence/db.js";
import { connectPrivateAccount } from "../exchange/private-socket.js";
import { createSpotOrder, exchangeMarketSymbol, getBalances, getOrderStatuses } from "../exchange/account.js";
import { EmaRsiStrategy } from "../strategy/strategy.js";
import { TradingEngine } from "../engine/trading-engine.js";
import { buyQuantityForBudget, simulateMarketFill } from "../execution/fills.js";
import { marketDataPair } from "../exchange/coindcx.js";
import type { OrderBookSnapshot } from "../execution/types";
import { transitionOrderState } from "../domain/order.js";
import type { OrderState } from "../domain/types";
import { orderStateFromExchange } from "../exchange/order-state.js";
import { checkEntryRisk, submitWithEntryRisk } from "../domain/risk.js";
import { insertOrderIntent, loadPendingOrderIntents, unappliedFillQuantity } from "../persistence/order-intents.js";
import type { DashboardSnapshot, Direction, Position, Signal, Trade } from "./types";

const SOCKET_URL = "wss://stream-spot.coindcx.com";
const PRICES_CHANNEL = "currentPrices@spot@1s";
const PRICES_EVENT = "currentPrices@spot#update";
const HISTORY_LIMIT = 10;
const liveStrategy = new EmaRsiStrategy({
  fastEMA: config.fastEMA,
  slowEMA: config.slowEMA,
  rsiPeriod: config.rsiPeriod,
  rsiMin: config.rsiMin,
  rsiMax: config.rsiMax,
});
const engine = new TradingEngine(liveStrategy, config.liveCandleMinutes * 60_000);
const dailyHalted = new Set<string>();
const dailyStartingEquity = new Map<string, number>();

let liveHalted = config.killSwitch;

const snapshotListeners = new Set<(snapshot: DashboardSnapshot) => void>();
const events: DashboardSnapshot["events"] = [];

function addEvent(level: DashboardSnapshot["events"][number]["level"], message: string) {
  events.unshift({ time: new Date().toLocaleTimeString("en-GB", { hour12: false }), level, message });
  events.splice(30);
}

const coins = [...new Set(config.pairs.map((pair) => pair.trim().toUpperCase()).filter(Boolean))];
const prices = new Map<string, number>();
const orderBooks = new Map<string, OrderBookSnapshot>();
const directions = new Map<string, Direction>();
const updatedAt = new Map<string, string>();
const lastTickTimeByCoin = new Map<string, number>();
const fastEma = new Map<string, number>();
const slowEma = new Map<string, number>();
const signals = new Map<string, Signal>();
const lastTriggeredSignal = new Map<string, Signal>();
const executionStatus = new Map<string, string>();
const pendingOrders = new Set<string>();
const positions = new Map<string, Position>();
const trades: Trade[] = [];
const livePositions = new Map<string, Position>();
const liveTrades: Trade[] = [];
const livePending = new Map<string,
  {
    side: "buy" | "sell";
    quantity: number;
    appliedQuantity: number;
    price: number;
    submittedAt: string;
    orderId?: string;
    clientOrderId: string;
  }>();
const paperFillModel = {
  feePercent: config.feePercent,
  slippagePercent: config.slippagePercent,
  latencyMs: config.simulatedLatencyMs,
  latencySlippagePerSecond: config.latencySlippagePerSecond,
  maxBookParticipation: config.maxBookParticipation,
};

let balance = config.capital;
let realizedPnL = 0;
let connectionStatus = "CONNECTING";
let accountConnectionStatus = "DISABLED";
let privateSocketStatus = "NOT CONNECTED";
let accountError = "";
let marketError = "";
let lastPriceReceivedAt = 0;
const marketFeedStartedAt = Date.now();
let accountBalances: Array<{ currency: string; balance: number; locked_balance: number }> = [];
let socket: SocketIOClient.Socket | undefined;
let privateSocket: SocketIOClient.Socket | undefined;
let shuttingDown = false;
let tickerPollInFlight = false;
let staleAlerted = false;

function restoreAccount() {
  const saved = db.prepare("SELECT balance, realized_pnl FROM engine_paper_state WHERE id=1").get() as {
    balance: number;
    realized_pnl: number;
  } | null;
  balance = saved?.balance ?? config.capital;
  realizedPnL = saved?.realized_pnl ?? 0;

  const rows = db.prepare(
      "SELECT coin, entry_price AS entryPrice, quantity, invested_amount AS investedAmount, opened_at AS openedAt FROM engine_paper_positions",
    )
    .all() as Array<Position & { coin: string }>;

  for (const row of rows)
    positions.set(row.coin, {
      entryPrice: row.entryPrice,
      quantity: row.quantity,
      investedAmount: row.investedAmount,
      openedAt: row.openedAt,
    });

  trades.push(
    ...(db
      .prepare(
        "SELECT coin, entry_price AS entryPrice, exit_price AS exitPrice, quantity, invested_amount AS investedAmount, sale_proceeds AS saleProceeds, realized_pnl AS realizedPnL, opened_at AS openedAt, closed_at AS closedAt FROM engine_paper_trades ORDER BY id",
      )
      .all() as Trade[]),
  );

  for (const trade of trades) executionStatus.set(trade.coin, "SELL EXECUTED");

  for (const coin of positions.keys()) executionStatus.set(coin, "POSITION RESTORED");

  if (!saved) persistAccount();

  accountBalances = db
    .prepare("SELECT currency, balance, locked_balance FROM coindcx_balances ORDER BY currency")
    .all() as typeof accountBalances;
  accountConnectionStatus = "BALANCE API OK";
  accountError = "";

  const liveRows = db
    .prepare(
      "SELECT coin, entry_price AS entryPrice, quantity, invested_amount AS investedAmount, opened_at AS openedAt FROM coindcx_live_positions",
    )
    .all() as Array<Position & { coin: string }>;

  for (const row of liveRows)
    livePositions.set(row.coin, {
      entryPrice: row.entryPrice,
      quantity: row.quantity,
      investedAmount: row.investedAmount,
      openedAt: row.openedAt,
    });

  const pendingRows = loadPendingOrderIntents(db);
  for (const order of pendingRows) {
    livePending.set(order.symbol, {
      clientOrderId: order.clientOrderId,
      side: order.side,
      quantity: order.quantity,
      appliedQuantity: order.appliedQuantity,
      price: prices.get(order.symbol) ?? 0,
      submittedAt: new Date().toISOString().replace("T", " ").slice(0, 19),
      orderId: order.orderId,
    });
    executionStatus.set(order.symbol, `LIVE ORDER ${order.state}`);
  }
  const riskRows = db
    .prepare("SELECT day,starting_equity AS startingEquity,halted FROM daily_risk_state WHERE mode=?")
    .all(config.liveTrading ? "LIVE" : "PAPER") as Array<{ day: string; startingEquity: number; halted: number }>;
  for (const risk of riskRows) {
    dailyStartingEquity.set(risk.day, risk.startingEquity);
    if (risk.halted) dailyHalted.add(risk.day);
  }

  liveTrades.push(
    ...(db
      .prepare(
        "SELECT coin, entry_price AS entryPrice, exit_price AS exitPrice, quantity, invested_amount AS investedAmount, sale_proceeds AS saleProceeds, realized_pnl AS realizedPnL, opened_at AS openedAt, closed_at AS closedAt FROM coindcx_live_trades ORDER BY id",
      )
      .all() as Trade[]),
  );
  addEvent("INFO", `Restored ${trades.length} trades and ${positions.size} positions from SQLite`);
}

function saveBalances(data: unknown) {
  if (!Array.isArray(data)) return;

  const rows = data
    .map((item) => (item && typeof item === "object" ? (item as Record<string, unknown>) : null))
    .filter((item): item is Record<string, unknown> => item !== null)
    .map((item) => ({
      currency: String(item.currency_short_name ?? item.currency ?? "").toUpperCase(),
      balance: Number(item.balance),
      locked: Number(item.locked_balance ?? 0),
    }))
    .filter((item) => item.currency && Number.isFinite(item.balance) && Number.isFinite(item.locked));

  if (rows.length) {
    const transaction = db.transaction(() => {
      const upsert = db.prepare(
        "INSERT INTO coindcx_balances (currency,balance,locked_balance,updated_at) VALUES (?,?,?,?) ON CONFLICT(currency) DO UPDATE SET balance=excluded.balance,locked_balance=excluded.locked_balance,updated_at=excluded.updated_at",
      );
      for (const row of rows) upsert.run(row.currency, row.balance, row.locked, Date.now());
    });

    transaction();
  }

  accountBalances = db
    .prepare("SELECT currency, balance, locked_balance FROM coindcx_balances ORDER BY currency")
    .all() as typeof accountBalances;

  if (rows.length) addEvent("INFO", `Exchange balances refreshed · ${rows.length} currencies`);
}

function saveAccountEvent(kind: "order" | "trade", data: unknown) {
  const events = Array.isArray(data) ? data : [data];

  const transaction = db.transaction(() => {
    for (const item of events) {
      if (!item || typeof item !== "object") continue;

      const event = item as Record<string, unknown>;
      const payload = JSON.stringify(event);
      const key = String(event.id ?? event.t ?? event.client_order_id ?? `${Date.now()}-${Math.random()}`);

      if (kind === "order") {
        db.prepare(
          "INSERT OR IGNORE INTO coindcx_order_events (event_key,order_id,market,side,status,payload_json,received_at) VALUES (?,?,?,?,?,?,?)",
        ).run(
          key,
          String(event.id ?? ""),
          String(event.market ?? ""),
          String(event.side ?? ""),
          String(event.status ?? ""),
          payload,
          Date.now(),
        );
      } else {
        db.prepare(
          "INSERT OR IGNORE INTO coindcx_trade_events (event_key,order_id,market,price,quantity,payload_json,received_at) VALUES (?,?,?,?,?,?,?)",
        ).run(
          key,
          String(event.o ?? event.order_id ?? ""),
          String(event.s ?? event.market ?? ""),
          Number(event.p ?? event.price) || null,
          Number(event.q ?? event.quantity) || null,
          payload,
          Date.now(),
        );
      }
    }
  });

  transaction();

  if (kind === "order") reconcileLiveOrders(events);
}

async function reconcilePendingOrders() {
  const pending = [...livePending.values()];
  for (let offset = 0; offset < pending.length; offset += 10) {
    const batch = pending.slice(offset, offset + 10);
    try {
      const updates = await getOrderStatuses(batch.map((order) => order.clientOrderId));
      if (updates.length) saveAccountEvent("order", updates);
    } catch (error) {
      addEvent("WARN", `Live order reconciliation failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

function reconcileLiveOrders(events: unknown[]) {
  for (const value of events) {
    if (!value || typeof value !== "object") continue;

    const event = value as Record<string, unknown>;
    const market = exchangeMarketSymbol(String(event.market ?? ""));
    const coin = coins.find((symbol) => exchangeMarketSymbol(symbol) === market);
    const status = String(event.status ?? "").toLowerCase();
    const pending = coin ? livePending.get(coin) : undefined;

    if (coin && pending) {
      const incoming = orderStateFromExchange(status);
      if (incoming) {
        const stored = db
          .prepare("SELECT state FROM live_order_intents WHERE client_order_id=?")
          .get(pending.clientOrderId) as { state: string } | null;
        const current = (stored?.state ?? "NEW") as OrderState;
        const mapped = transitionOrderState(current, incoming);
        db.prepare("UPDATE live_order_intents SET state=?,updated_at=? WHERE client_order_id=?").run(
          mapped,
          Date.now(),
          pending.clientOrderId,
        );
        executionStatus.set(coin, `LIVE ORDER ${mapped}`);
      }
    }

    if (!coin || !pending || !["filled", "partially_filled", "rejected", "cancelled"].includes(status)) continue;

    const state = status === "partially_filled" ? "PARTIAL" : status.toUpperCase();
    db.prepare("UPDATE live_order_intents SET state=?,updated_at=? WHERE client_order_id=?").run(
      state,
      Date.now(),
      pending.clientOrderId,
    );

    const updateOrderId = String(event.id ?? "");
    const updateClientId = String(event.client_order_id ?? "");

    const clientIdMatches = updateClientId === pending.clientOrderId;
    const exchangeIdMatches = Boolean(pending.orderId && updateOrderId && pending.orderId === updateOrderId);
    if (!clientIdMatches && !exchangeIdMatches) continue;

    const remaining = Number(event.remaining_quantity ?? pending.quantity);
    const cumulativeFilled = Math.max(
      0,
      pending.quantity - (Number.isFinite(remaining) ? remaining : pending.quantity),
    );
    const filled = unappliedFillQuantity(pending.appliedQuantity, cumulativeFilled, pending.quantity);
    const fillPrice = Number(event.avg_price ?? event.price_per_unit ?? pending.price);
    const current = livePositions.get(coin);

    if (filled > 0 && Number.isFinite(fillPrice) && fillPrice > 0) {
      if (pending.side === "buy") {
        const oldQuantity = current?.quantity ?? 0;
        const quantity = oldQuantity + filled;
        const investedAmount = (current?.investedAmount ?? 0) + filled * fillPrice;
        const openedAt = current?.openedAt ?? pending.submittedAt;
        const position = { entryPrice: investedAmount / quantity, quantity, investedAmount, openedAt };
        const transaction = db.transaction(() =>
          db
            .prepare(
              "INSERT INTO coindcx_live_positions (coin,entry_price,quantity,invested_amount,opened_at) VALUES (?,?,?,?,?) ON CONFLICT(coin) DO UPDATE SET entry_price=excluded.entry_price,quantity=excluded.quantity,invested_amount=excluded.invested_amount",
            )
            .run(coin, position.entryPrice, quantity, investedAmount, openedAt),
        );
        transaction();
        livePositions.set(coin, position);
        addEvent("TRADE", `LIVE buy filled · ${coin}`);
      } else if (current) {
        const sold = Math.min(current.quantity, filled);
        const proceeds = sold * fillPrice;
        const pnl = proceeds - sold * current.entryPrice;

        if (sold >= current.quantity - 1e-12) {
          const closedAt = new Date(Number(event.updated_at ?? Date.now()))
            .toISOString()
            .replace("T", " ")
            .slice(0, 19);
          const trade: Trade = {
            coin,
            entryPrice: current.entryPrice,
            exitPrice: fillPrice,
            quantity: sold,
            investedAmount: sold * current.entryPrice,
            saleProceeds: proceeds,
            realizedPnL: pnl,
            openedAt: current.openedAt,
            closedAt,
          };
          const transaction = db.transaction(() => {
            db.prepare(
              "INSERT INTO coindcx_live_trades (coin,entry_price,exit_price,quantity,invested_amount,sale_proceeds,realized_pnl,opened_at,closed_at) VALUES (?,?,?,?,?,?,?,?,?)",
            ).run(
              coin,
              trade.entryPrice,
              trade.exitPrice,
              trade.quantity,
              trade.investedAmount,
              trade.saleProceeds,
              trade.realizedPnL,
              trade.openedAt,
              trade.closedAt,
            );
            db.prepare("DELETE FROM coindcx_live_positions WHERE coin=?").run(coin);
          });
          transaction();
          liveTrades.push(trade);
          livePositions.delete(coin);
          addEvent("TRADE", `LIVE sell filled · ${coin} · P&L ${pnl.toFixed(2)} ${config.quote}`);
        } else {
          const quantity = current.quantity - sold;
          const investedAmount = quantity * current.entryPrice;
          const transaction = db.transaction(() =>
            db
              .prepare("UPDATE coindcx_live_positions SET quantity=?,invested_amount=? WHERE coin=?")
              .run(quantity, investedAmount, coin),
          );
          transaction();
          livePositions.set(coin, { ...current, quantity, investedAmount });
        }
      }
      pending.appliedQuantity = Math.min(pending.quantity, cumulativeFilled);
      db.prepare("UPDATE live_order_intents SET applied_quantity=?,updated_at=? WHERE client_order_id=?").run(
        pending.appliedQuantity,
        Date.now(),
        pending.clientOrderId,
      );
    }
    if (["filled", "rejected", "cancelled"].includes(status)) {
      livePending.delete(coin);
      executionStatus.set(coin, `LIVE ${pending.side.toUpperCase()} ${status.toUpperCase()}`);
    }
  }
}

function persistAccount() {
  const transaction = db.transaction(() => {
    db.prepare(
      "INSERT INTO engine_paper_state (id,balance,realized_pnl) VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET balance=excluded.balance, realized_pnl=excluded.realized_pnl",
    ).run(balance, realizedPnL);
  });

  transaction();
}

function executeTrade(coin: string, signal: Signal, price: number, time: string) {
  if (signal !== "BUY" && signal !== "SELL") return;

  const retryPartialExit = signal === "SELL" && executionStatus.get(coin) === "SELL PARTIALLY FILLED";
  if (lastTriggeredSignal.get(coin) === signal && !retryPartialExit) return;

  lastTriggeredSignal.set(coin, signal);
  if (pendingOrders.has(coin)) return;
  const day = new Date().toISOString().slice(0, 10);
  const liveMode = config.liveTrading;
  const activePositions = liveMode ? livePositions : positions;
  const exposure = [...activePositions.values()].reduce((sum, position) => sum + position.investedAmount, 0);
  const equity = (liveMode ? quoteBalanceForRisk() : balance) + exposure;
  const rejection = checkEntryRisk(
    {
      killSwitch: liveMode && liveHalted,
      stale: liveMode && Date.now() - lastPriceReceivedAt > config.staleDataSeconds * 1000,
      dailyPnl: dailyHalted.has(day) ? -config.dailyLossLimit : 0,
      openPositions: activePositions.size,
      currentExposure: exposure,
      proposedExposure: config.paperTradeAmount,
      equity,
    },
    {
      dailyLossLimit: config.dailyLossLimit,
      maxConcurrentPositions: config.maxConcurrentPositions,
      maxPositionPercent: config.maxPositionPercent,
    },
  );
  if (!liveMode && rejection && signal === "BUY") {
    executionStatus.set(coin, `HALTED: ${rejection.replaceAll("_", " ")}`);
    return;
  }
  if (!liveMode && dailyHalted.has(day) && signal === "BUY") {
    executionStatus.set(coin, "HALTED: DAILY LOSS LIMIT");
    return;
  }

  if (config.liveTrading) {
    if (livePending.has(coin)) return;

    if (pendingOrders.has(coin)) return;
    if (signal === "BUY") {
      const blocked = submitWithEntryRisk({
        killSwitch: liveHalted,
        stale: Date.now() - lastPriceReceivedAt > config.staleDataSeconds * 1000,
        dailyPnl: dailyHalted.has(day) ? -config.dailyLossLimit : 0,
        openPositions: activePositions.size,
        currentExposure: exposure,
        proposedExposure: config.paperTradeAmount,
        equity,
      }, {
        dailyLossLimit: config.dailyLossLimit,
        maxConcurrentPositions: config.maxConcurrentPositions,
        maxPositionPercent: config.maxPositionPercent,
      }, () => {
        pendingOrders.add(coin);
        void executeLiveTrade(coin, signal, price, time);
      });
      if (blocked) executionStatus.set(coin, `HALTED: ${blocked.replaceAll("_", " ")}`);
      return;
    }
    pendingOrders.add(coin);
    void executeLiveTrade(coin, signal, price, time);

    return;
  }

  if (signal === "BUY") {
    if (positions.has(coin)) {
      if (!new Set(["BUY EXECUTED", "SELL EXECUTED"]).has(executionStatus.get(coin) ?? ""))
        executionStatus.set(coin, "POSITION ALREADY OPEN");
      return;
    }

    if (positions.size >= config.maxConcurrentPositions) {
      executionStatus.set(coin, "BUY BLOCKED: MAX OPEN POSITIONS");
      return;
    }

    if (balance < config.paperTradeAmount) {
      executionStatus.set(coin, "BUY BLOCKED: LOW BALANCE");
      return;
    }

    const exposure = [...positions.values()].reduce((sum, position) => sum + position.investedAmount, 0);
    const equity = balance + exposure;
    if (exposure + config.paperTradeAmount > equity * config.maxPositionPercent * config.maxConcurrentPositions) {
      executionStatus.set(coin, "BUY BLOCKED: MAX EXPOSURE");
      return;
    }

    const quantity = buyQuantityForBudget(config.paperTradeAmount, price, paperFillModel);

    if (!Number.isFinite(quantity) || quantity <= 0) {
      executionStatus.set(coin, "BUY BLOCKED: INVALID QUANTITY");
      return;
    }

    const fill = simulateMarketFill("BUY", price, quantity, paperFillModel, {
      book: orderBooks.get(coin),
      now: Date.now(),
    });
    if (fill.quantity <= 0) {
      executionStatus.set(coin, "BUY BLOCKED: NO AVAILABLE BOOK DEPTH");
      return;
    }
    const totalCost = fill.quoteAmount + fill.fee;
    if (totalCost > balance) {
      executionStatus.set(coin, "BUY BLOCKED: LOW BALANCE AFTER FEES");
      return;
    }
    const nextBalance = balance - totalCost;

    const transaction = db.transaction(() => {
      db.prepare(
        "INSERT INTO engine_paper_state (id,balance,realized_pnl) VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET balance=excluded.balance, realized_pnl=excluded.realized_pnl",
      ).run(nextBalance, realizedPnL);
      db.prepare(
        "INSERT INTO engine_paper_positions (coin,entry_price,quantity,invested_amount,opened_at) VALUES (?,?,?,?,?)",
      ).run(coin, fill.price, fill.quantity, fill.quoteAmount + fill.fee, time);
    });

    try {
      transaction();
    } catch {
      executionStatus.set(coin, "BUY BLOCKED: SQLITE ERROR");
      addEvent("ERROR", `Could not save paper BUY for ${coin} to SQLite`);
      return;
    }

    balance = nextBalance;

    positions.set(coin, {
      entryPrice: fill.price,
      quantity: fill.quantity,
      investedAmount: fill.quoteAmount + fill.fee,
      openedAt: time,
    });

    executionStatus.set(coin, "BUY EXECUTED");
    addEvent("TRADE", `Paper buy · ${coin} · ${config.currencySymbol}${config.paperTradeAmount.toFixed(2)}`);
  } else if (signal === "SELL") {
    const position = positions.get(coin);
    if (!position) {
      if (executionStatus.get(coin) !== "SELL EXECUTED") executionStatus.set(coin, "NO OPEN POSITION");
      return;
    }

    const fill = simulateMarketFill("SELL", price, position.quantity, paperFillModel, {
      book: orderBooks.get(coin),
      now: Date.now(),
    });
    if (fill.quantity <= 0) {
      executionStatus.set(coin, "SELL BLOCKED: NO AVAILABLE BOOK DEPTH");
      return;
    }
    const proceeds = fill.quoteAmount - fill.fee;
    const soldInvested = position.investedAmount * (fill.quantity / position.quantity);
    const pnl = proceeds - soldInvested;
    const nextBalance = balance + proceeds;
    const nextRealizedPnL = realizedPnL + pnl;

    const transaction = db.transaction(() => {
      db.prepare(
        "INSERT INTO engine_paper_trades (coin,entry_price,exit_price,quantity,invested_amount,sale_proceeds,realized_pnl,opened_at,closed_at) VALUES (?,?,?,?,?,?,?,?,?)",
      ).run(coin, position.entryPrice, fill.price, fill.quantity, soldInvested, proceeds, pnl, position.openedAt, time);
      if (fill.remainingQuantity <= 1e-12) db.prepare("DELETE FROM engine_paper_positions WHERE coin=?").run(coin);
      else
        db.prepare("UPDATE engine_paper_positions SET quantity=?,invested_amount=? WHERE coin=?").run(
          fill.remainingQuantity,
          position.investedAmount - soldInvested,
          coin,
        );
      db.prepare(
        "INSERT INTO engine_paper_state (id,balance,realized_pnl) VALUES (1,?,?) ON CONFLICT(id) DO UPDATE SET balance=excluded.balance, realized_pnl=excluded.realized_pnl",
      ).run(nextBalance, nextRealizedPnL);
    });

    try {
      transaction();
    } catch {
      executionStatus.set(coin, "SELL BLOCKED: SQLITE ERROR");
      addEvent("ERROR", `Could not save paper SELL for ${coin} to SQLite`);
      return;
    }

    balance = nextBalance;
    realizedPnL = nextRealizedPnL;

    trades.push({
      coin,
      entryPrice: position.entryPrice,
      exitPrice: fill.price,
      quantity: fill.quantity,
      investedAmount: soldInvested,
      saleProceeds: proceeds,
      realizedPnL: pnl,
      openedAt: position.openedAt,
      closedAt: time,
    });

    if (fill.remainingQuantity <= 1e-12) positions.delete(coin);
    else
      positions.set(coin, {
        ...position,
        quantity: fill.remainingQuantity,
        investedAmount: position.investedAmount - soldInvested,
      });
    executionStatus.set(coin, fill.status === "FILLED" ? "SELL EXECUTED" : "SELL PARTIALLY FILLED");
    addEvent("TRADE", `Paper sell · ${coin} · P&L ${pnl.toFixed(2)} ${config.quote}`);
  }
}

async function executeLiveTrade(coin: string, signal: Signal, price: number, time: string) {
  if (signal !== "BUY" && signal !== "SELL") return;

  const position = livePositions.get(coin);

  if (signal === "BUY" && position) {
    executionStatus.set(coin, "LIVE POSITION ALREADY OPEN");
    return;
  }
  if (signal === "SELL" && !position) {
    executionStatus.set(coin, "LIVE NO BOT POSITION TO SELL");
    return;
  }

  const quoteBalance = accountBalances.find((row) => row.currency === config.quote)?.balance ?? 0;
  const buyAmount = Math.min(config.paperTradeAmount, quoteBalance);
  const requestedQuantity = signal === "BUY" ? buyAmount / price : position!.quantity;

  if (signal === "BUY" && buyAmount <= 0) {
    executionStatus.set(coin, "LIVE BUY BLOCKED: NO EXCHANGE BALANCE");
    return;
  }

  if (!Number.isFinite(requestedQuantity) || requestedQuantity <= 0) {
    executionStatus.set(coin, "LIVE ORDER BLOCKED: INVALID QUANTITY");
    return;
  }

  pendingOrders.add(coin);
  executionStatus.set(coin, `LIVE ${signal} SUBMITTING`);

  render();

  const clientOrderId = `${coin.toLowerCase()}-${Date.now()}`.slice(0, 36);
  const pending = {
    side: signal === "BUY" ? ("buy" as const) : ("sell" as const),
    quantity: requestedQuantity,
    appliedQuantity: 0,
    price,
    submittedAt: time,
    orderId: undefined as string | undefined,
    clientOrderId,
  };
  livePending.set(coin, pending);
  insertOrderIntent(db, { clientOrderId, symbol: coin, side: pending.side, quantity: requestedQuantity, state: "NEW" });

  try {
    const result = await createSpotOrder({
      side: signal === "BUY" ? "buy" : "sell",
      market: exchangeMarketSymbol(coin),
      quantity: requestedQuantity,
      type: "market_order",
      clientOrderId,
    });
    const response = Array.isArray(result) ? result[0] : result;
    const orderId =
      typeof response === "object" && response !== null ? String((response as Record<string, unknown>).id ?? "") : "";

    pending.orderId = orderId;
    db.prepare("UPDATE live_order_intents SET state=?,exchange_order_id=?,updated_at=? WHERE client_order_id=?").run(
      orderId ? "ACKED" : "NEW",
      orderId || null,
      Date.now(),
      clientOrderId,
    );

    const id = orderId || "accepted";
    executionStatus.set(coin, `LIVE ${signal} SENT ${id}`);
    void reconcilePendingOrders();
  } catch (error) {
    db.prepare("UPDATE live_order_intents SET state='UNKNOWN',updated_at=? WHERE client_order_id=?").run(
      Date.now(),
      clientOrderId,
    );
    executionStatus.set(coin, `LIVE ${signal} UNKNOWN · RECONCILING`);
    addEvent(
      "ERROR",
      `CoinDCX live ${signal.toLowerCase()} failed for ${coin}: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    pendingOrders.delete(coin);
    render();
  }
}

function normalize(value: unknown) {
  return String(value)
    .trim()
    .toUpperCase()
    .replace(/^(?:I|B|KC)-/, "")
    .replace(/[^A-Z0-9]/g, "");
}

function extractPrices(response: unknown): Record<string, unknown> {
  try {
    let parsed = typeof response === "string" ? (JSON.parse(response) as unknown) : response;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    let data: unknown = (parsed as Record<string, unknown>).data ?? parsed;
    if (typeof data === "string") data = JSON.parse(data) as unknown;
    if (!data || typeof data !== "object" || Array.isArray(data)) return {};
    const marketPrices = (data as Record<string, unknown>).prices;
    return marketPrices && typeof marketPrices === "object" && !Array.isArray(marketPrices)
      ? (marketPrices as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function normalizeLevels(value: unknown): OrderBookSnapshot["bids"] {
  if (Array.isArray(value))
    return value.flatMap((item) => {
      if (Array.isArray(item)) {
        const price = Number(item[0]);
        const quantity = Number(item[1]);
        return price > 0 && quantity > 0 ? [{ price, quantity }] : [];
      }
      if (item && typeof item === "object") {
        const row = item as Record<string, unknown>;
        const price = Number(row.price);
        const quantity = Number(row.quantity ?? row.qty);
        return price > 0 && quantity > 0 ? [{ price, quantity }] : [];
      }
      return [];
    });
  if (value && typeof value === "object")
    return Object.entries(value as Record<string, unknown>).flatMap(([rawPrice, rawQuantity]) => {
      const price = Number(rawPrice);
      const quantity = Number(rawQuantity);
      return price > 0 && quantity > 0 ? [{ price, quantity }] : [];
    });
  return [];
}

function handleDepth(response: unknown) {
  try {
    let parsed = typeof response === "string" ? (JSON.parse(response) as unknown) : response;
    if (!parsed || typeof parsed !== "object") return;
    let payload: unknown = (parsed as Record<string, unknown>).data ?? parsed;
    if (typeof payload === "string") payload = JSON.parse(payload) as unknown;
    if (!payload || typeof payload !== "object") return;
    const row = payload as Record<string, unknown>;
    const key = normalize(row.market ?? row.pair ?? row.s ?? row.channelName ?? row.channel ?? "");
    const coin = coins.find((symbol) => normalize(symbol) === key);
    const bids = normalizeLevels(row.bids);
    const asks = normalizeLevels(row.asks);
    if (coin && bids.length && asks.length)
      orderBooks.set(coin, { observedAt: Number(row.timestamp ?? row.ts) || Date.now(), bids, asks });
  } catch {
    /* Ignore malformed depth frames; ticker and fallback fills remain available. */
  }
}

function handlePrices(response: unknown) {
  const symbolMap = new Map(coins.map((coin) => [normalize(coin), coin]));
  const timestamp = new Date();
  const timeText = timestamp.toLocaleTimeString("en-GB", { hour12: false });
  const executedAt = timestamp.toISOString().replace("T", " ").slice(0, 19);
  for (const [symbol, rawPrice] of Object.entries(extractPrices(response))) {
    const coin = symbolMap.get(normalize(symbol));
    const price = Number(rawPrice);
    if (!coin || !Number.isFinite(price) || price <= 0) continue;
    const previous = prices.get(coin);
    directions.set(coin, previous === undefined ? "NEW" : price > previous ? "UP" : price < previous ? "DOWN" : "SAME");
    prices.set(coin, price);
    updatedAt.set(coin, timeText);
    const priorTickTime = lastTickTimeByCoin.get(coin);
    if (priorTickTime !== undefined && timestamp.getTime() - priorTickTime > config.liveCandleMinutes * 60_000) {
      signals.set(coin, "WAITING DATA");
      addEvent("WARN", `Candle gap detected for ${coin} after reconnect · strategy indicators reset`);
    }
    lastTickTimeByCoin.set(coin, timestamp.getTime());
    lastPriceReceivedAt = Date.now();
    staleAlerted = false;
    marketError = "";
    const decision = engine.onTick(coin, price, timestamp.getTime(), {
      hasPosition: config.liveTrading ? livePositions.has(coin) : positions.has(coin),
    });
    if (decision) {
      const closed = decision.candle;
      db.prepare(
        "INSERT INTO candles (symbol,timeframe,timestamp,open,high,low,close,volume) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(symbol,timeframe,timestamp) DO UPDATE SET open=excluded.open,high=excluded.high,low=excluded.low,close=excluded.close,volume=excluded.volume",
      ).run(
        coin,
        `${config.liveCandleMinutes}m`,
        closed.time,
        closed.open,
        closed.high,
        closed.low,
        closed.close,
        closed.volume,
      );
      const indicators = liveStrategy.getLatestIndicators(coin);
      const currentFastEma = indicators.fastEMA;
      const currentSlowEma = indicators.slowEMA;
      if (currentFastEma !== undefined) fastEma.set(coin, currentFastEma);
      if (currentSlowEma !== undefined) slowEma.set(coin, currentSlowEma);
      const signal = decision.signal;
      signals.set(coin, signal);
      const day = new Date(closed.time).toISOString().slice(0, 10);
      const pnlToday = config.liveTrading
        ? liveTrades
            .filter((trade) => trade.closedAt.startsWith(day))
            .reduce((sum, trade) => sum + trade.realizedPnL, 0)
        : trades.filter((trade) => trade.closedAt.startsWith(day)).reduce((sum, trade) => sum + trade.realizedPnL, 0);
      const openPositions = config.liveTrading ? livePositions : positions;
      const markedValue = [...openPositions.entries()].reduce(
        (sum, [symbol, position]) => sum + position.quantity * (prices.get(symbol) ?? position.entryPrice),
        0,
      );
      const equityNow = (config.liveTrading ? quoteBalanceForRisk() : balance) + markedValue;
      const startingEquity = dailyStartingEquity.get(day) ?? equityNow;
      if (!dailyStartingEquity.has(day)) {
        dailyStartingEquity.set(day, startingEquity);
        db.prepare(
          "INSERT INTO daily_risk_state (mode,day,starting_equity,halted,updated_at) VALUES (?,?,?,0,?) ON CONFLICT(mode,day) DO NOTHING",
        ).run(config.liveTrading ? "LIVE" : "PAPER", day, startingEquity, Date.now());
      }
      if (Math.min(pnlToday, equityNow - startingEquity) <= -config.dailyLossLimit) {
        dailyHalted.add(day);
        db.prepare("UPDATE daily_risk_state SET halted=1,updated_at=? WHERE mode=? AND day=?").run(
          Date.now(),
          config.liveTrading ? "LIVE" : "PAPER",
          day,
        );
      }
      if (liveHalted || Date.now() - timestamp.getTime() > config.staleDataSeconds * 1000) {
        executionStatus.set(coin, "HALTED: RISK OR STALE DATA");
      } else {
        const retrySignal =
          !config.liveTrading && executionStatus.get(coin) === "SELL PARTIALLY FILLED" ? "SELL" : signal;
        executeTrade(
          coin,
          retrySignal,
          price,
          new Date(timestamp.getTime()).toISOString().replace("T", " ").slice(0, 19),
        );
      }
    }
  }
  render();
}

function quoteBalanceForRisk() {
  return accountBalances.find((row) => row.currency === config.quote)?.balance ?? 0;
}

async function pollPublicTicker() {
  if (tickerPollInFlight) return;

  tickerPollInFlight = true;
  try {
    const response = await axios.get<Array<{ market?: string; last_price?: string | number }>>(
      "https://api.coindcx.com/exchange/ticker",
      { timeout: 10_000 },
    );
    if (!Array.isArray(response.data)) throw new Error("Unexpected ticker response format");
    const selected = new Set(coins.map(normalize));
    const pricesByMarket: Record<string, number> = {};
    for (const row of response.data) {
      const market = normalize(row.market ?? "");
      const price = Number(row.last_price);
      if (selected.has(market) && Number.isFinite(price) && price > 0) {
        const coin = coins.find((symbol) => normalize(symbol) === market);
        if (coin) pricesByMarket[coin] = price;
      }
    }
    if (Object.keys(pricesByMarket).length) handlePrices({ data: { prices: pricesByMarket } });
    else if (!coins.every((coin) => prices.has(coin))) marketError = `No ticker rows found for ${coins.join(", ")}`;
  } catch (error) {
    marketError = error instanceof Error ? error.message : String(error);
  } finally {
    tickerPollInFlight = false;
  }
}

export function getPaperDashboardSnapshot(): DashboardSnapshot {
  const portfolioPositions = config.liveTrading ? livePositions : positions;
  const portfolioTrades = config.liveTrading ? liveTrades : trades;
  const quoteBalance = accountBalances.find((row) => row.currency === config.quote)?.balance ?? 0;
  const open = [...portfolioPositions.entries()];
  const invested = open.reduce((sum, [, p]) => sum + p.investedAmount, 0);
  const marketValue = open.reduce((sum, [coin, p]) => sum + p.quantity * (prices.get(coin) ?? p.entryPrice), 0);
  const unrealized = open.reduce(
    (sum, [coin, p]) => sum + ((prices.get(coin) ?? p.entryPrice) - p.entryPrice) * p.quantity,
    0,
  );
  const portfolio = (config.liveTrading ? quoteBalance : balance) + marketValue;
  const completed = portfolioTrades.length;
  const wins = portfolioTrades.filter((t) => t.realizedPnL > 0);
  const losses = portfolioTrades.filter((t) => t.realizedPnL < 0);
  const grossProfit = wins.reduce((sum, t) => sum + t.realizedPnL, 0);
  const grossLoss = losses.reduce((sum, t) => sum + Math.abs(t.realizedPnL), 0);
  const pnls = portfolioTrades.map((t) => t.realizedPnL);
  return {
    mode: config.liveTrading ? "LIVE" : "PAPER",
    quote: config.quote,
    currencySymbol: config.currencySymbol,
    strategy: liveStrategy.name,
    marketStatus: connectionStatus,
    accountStatus: accountConnectionStatus,
    privateSocketStatus,
    marketError,
    accountError,
    initialBalance: config.liveTrading ? quoteBalance : config.capital,
    availableBalance: config.liveTrading ? quoteBalance : balance,
    invested,
    marketValue,
    portfolioValue: portfolio,
    realizedPnL: portfolioTrades.reduce((sum, trade) => sum + trade.realizedPnL, 0),
    unrealizedPnL: unrealized,
    openPositions: open.length,
    totalTrades: completed,
    wins: wins.length,
    losses: losses.length,
    breakeven: completed - wins.length - losses.length,
    winRate: completed ? (wins.length / completed) * 100 : 0,
    grossProfit,
    grossLoss,
    averageWin: wins.length ? grossProfit / wins.length : 0,
    averageLoss: losses.length ? losses.reduce((sum, t) => sum + t.realizedPnL, 0) / losses.length : 0,
    bestTrade: pnls.length ? Math.max(...pnls) : 0,
    worstTrade: pnls.length ? Math.min(...pnls) : 0,
    markets: coins.map((symbol) => ({
      symbol,
      price: prices.get(symbol),
      direction: directions.get(symbol) ?? "NEW",
      fastEma: fastEma.get(symbol),
      slowEma: slowEma.get(symbol),
      signal: signals.get(symbol) ?? "WAITING DATA",
      orderStatus: executionStatus.get(symbol) ?? "—",
      updatedAt: updatedAt.get(symbol) ?? "—",
    })),
    positions: open.map(([symbol, position]) => {
      const currentPrice = prices.get(symbol) ?? position.entryPrice;
      const pnl = (currentPrice - position.entryPrice) * position.quantity;
      return {
        symbol,
        quantity: position.quantity,
        entryPrice: position.entryPrice,
        currentPrice,
        invested: position.investedAmount,
        marketValue: position.quantity * currentPrice,
        pnl,
        pnlPercent: position.investedAmount ? (pnl / position.investedAmount) * 100 : 0,
        openedAt: position.openedAt,
      };
    }),
    trades: [...portfolioTrades].slice(-HISTORY_LIMIT).reverse(),
    balances: [...accountBalances].slice(0, 8),
    equity: [config.liveTrading ? quoteBalance : config.capital, ...portfolioTrades.map((t) => t.realizedPnL)],
    events: [...events],
  };
}

function render() {
  const snapshot = getPaperDashboardSnapshot();
  for (const listener of snapshotListeners) listener(snapshot);
}

export function subscribePaperDashboard(listener: (snapshot: DashboardSnapshot) => void) {
  snapshotListeners.add(listener);
  listener(getPaperDashboardSnapshot());
  return () => {
    snapshotListeners.delete(listener);
  };
}

function cleanup() {
  if (shuttingDown) return;

  shuttingDown = true;

  try {
    persistAccount();
    db.prepare(
      "UPDATE live_order_intents SET state='UNKNOWN',updated_at=? WHERE state IN ('NEW','ACKED','PARTIAL')",
    ).run(Date.now());
  } catch (error) {
    addEvent("ERROR", `Shutdown persistence failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  clearInterval(refreshTimer);
  clearInterval(heartbeatTimer);
  clearInterval(marketFallbackTimer);
  clearInterval(accountRetryTimer);

  socket?.disconnect();
  privateSocket?.disconnect();
  process.exit(0);
}

let refreshTimer: ReturnType<typeof setInterval>;
let heartbeatTimer: ReturnType<typeof setInterval>;
let marketFallbackTimer: ReturnType<typeof setInterval>;
let accountRetryTimer: ReturnType<typeof setInterval>;

export async function runPaperTradingLoop(): Promise<never> {
  if (!config.paperTrading) throw new Error("Paper trading is disabled by PAPER_TRADING=false");
  if (!coins.length) throw new Error("TRADING_PAIRS is empty");
  if (config.capital <= 0 || config.paperTradeAmount <= 0 || config.paperTradeAmount > config.capital)
    throw new Error("PAPER_TRADE_AMOUNT must be positive and no greater than INITIAL_CAPITAL");
  restoreAccount();
  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);
  socket = io(SOCKET_URL, {
    transports: ["websocket"],
    reconnection: true,
    reconnectionAttempts: 0,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 30_000,
    randomizationFactor: 0.5,
    autoConnect: false,
  });
  socket.on("connect", () => {
    connectionStatus = "LIVE · SUBSCRIBING";
    addEvent("INFO", "Market socket connected · subscribing");
    socket?.emit("join", { channelName: PRICES_CHANNEL });
    for (const coin of coins) {
      const pair = marketDataPair(coin);
      if (pair) socket?.emit("join", { channelName: `${pair}@orderbook@20` });
    }
    render();
  });
  socket.on("disconnect", () => {
    connectionStatus = "RECONNECTING";
    addEvent("WARN", "Market socket disconnected · reconnecting");
    render();
  });
  socket.on("connect_error", (error: Error) => {
    connectionStatus = "RECONNECTING";
    marketError = error?.message ?? String(error);
    addEvent("ERROR", `Market connection · ${marketError}`);
    render();
  });
  socket.on("error", (error: Error) => {
    marketError = error?.message ?? String(error);
    addEvent("ERROR", `Market socket · ${marketError}`);
    render();
  });
  socket.on(PRICES_EVENT, handlePrices);
  socket.on("depth-update", handleDepth);
  if (config.coindcxApiKey && config.coindcxApiSecret) {
    accountConnectionStatus = "CONNECTING";
    privateSocket = connectPrivateAccount({
      onBalance: (data) => {
        try {
          saveBalances(data);
          render();
        } catch (error) {
          addEvent(
            "ERROR",
            `Balance update persistence failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      },

      onOrder: (data) => {
        try {
          saveAccountEvent("order", data);
          render();
        } catch (error) {
          addEvent(
            "ERROR",
            `Order update persistence failed: ${error instanceof Error ? error.message : String(error)}`,
          );
          render();
        }
      },
      onTrade: (data) => {
        try {
          saveAccountEvent("trade", data);
          render();
        } catch (error) {
          addEvent(
            "ERROR",
            `Trade update persistence failed: ${error instanceof Error ? error.message : String(error)}`,
          );
          render();
        }
      },
      onStatus: (status) => {
        privateSocketStatus = status;
        if (status.includes("CONNECTED") || status.includes("AUTHENTICATED")) void reconcilePendingOrders();
        render();
      },
    });
    const refreshBalances = () =>
      void getBalances()
        .then(saveBalances)
        .then(render)
        .catch((error) => {
          accountConnectionStatus = "AUTH ERROR";
          accountError = error instanceof Error ? error.message : String(error);
          if ((error as { response?: { status?: number } })?.response?.status === 401) {
            clearInterval(accountRetryTimer);
            accountConnectionStatus = "AUTH ERROR · CHECK API KEY";
          }
          render();
        });
    refreshBalances();
    accountRetryTimer = setInterval(refreshBalances, 60_000);
  } else {
    accountConnectionStatus = "NO API CREDENTIALS";
  }
  refreshTimer = setInterval(render, config.refreshInterval);

  heartbeatTimer = setInterval(() => {
    if (socket?.connected) socket.emit("ping", { data: "Ping message" });

    if (privateSocket?.connected) privateSocket.emit("ping", { data: "Ping message" });
  }, 25_000);

  marketFallbackTimer = setInterval(() => {
    if (Date.now() - (lastPriceReceivedAt || marketFeedStartedAt) > config.staleDataSeconds * 1000) {
      connectionStatus = "STALE DATA · SIGNALS HALTED";
      if (!staleAlerted) addEvent("WARN", "Market data is stale · trading signals halted");
      staleAlerted = true;
      render();
    }
    if (!socket?.connected || !prices.size || Date.now() - lastPriceReceivedAt > 1500)
      void pollPublicTicker().then(render);
  }, 1000);

  render();

  socket.connect();

  await new Promise<never>(() => {});
  throw new Error("Paper trading loop stopped unexpectedly");
}
