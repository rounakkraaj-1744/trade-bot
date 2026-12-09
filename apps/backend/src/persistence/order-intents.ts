import type { Database } from "bun:sqlite";
import type { OrderIntentInput, PersistedOrderIntent } from "./types";

export function insertOrderIntent(database: Database, intent: OrderIntentInput, now = Date.now()) {
  database.prepare(
      "INSERT INTO live_order_intents (client_order_id,symbol,side,quantity,state,exchange_order_id,applied_quantity,updated_at) VALUES (?,?,?,?,?,?,0,?)",
    ).run(
      intent.clientOrderId,
      intent.symbol,
      intent.side,
      intent.quantity,
      intent.state,
      intent.exchangeOrderId ?? null,
      now,
    );
}

export function loadPendingOrderIntents(database: Database): PersistedOrderIntent[] {
  return database.prepare(
      "SELECT client_order_id AS clientOrderId,symbol,side,quantity,state,exchange_order_id AS orderId,applied_quantity AS appliedQuantity FROM live_order_intents WHERE state NOT IN ('FILLED','CANCELLED','REJECTED')",
    ).all() as PersistedOrderIntent[];
}

export function unappliedFillQuantity( appliedQuantity: number, cumulativeFilled: number, requestedQuantity: number): number {
  if (![appliedQuantity, cumulativeFilled, requestedQuantity].every(Number.isFinite) || appliedQuantity < 0 || cumulativeFilled < 0 || requestedQuantity <= 0)
    throw new Error("Invalid order fill quantities");
  return Math.max(0, Math.min(requestedQuantity, cumulativeFilled) - Math.min(requestedQuantity, appliedQuantity));
}