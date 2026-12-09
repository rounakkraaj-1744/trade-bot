import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { insertOrderIntent, loadPendingOrderIntents, unappliedFillQuantity } from "./order-intents.js";

describe("durable order intents", () => {
  test("rejects duplicate client order IDs at persistence boundary", () => {
    const database = new Database(":memory:");
    database.exec(
      "CREATE TABLE live_order_intents (client_order_id TEXT PRIMARY KEY,symbol TEXT NOT NULL,side TEXT NOT NULL,quantity REAL NOT NULL,state TEXT NOT NULL,exchange_order_id TEXT,applied_quantity REAL NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL)",
    );
    const intent = {
      clientOrderId: "once-1",
      symbol: "BTCUSDT",
      side: "buy" as const,
      quantity: 1,
      state: "NEW" as const,
    };
    insertOrderIntent(database, intent, 1);
    expect(() => insertOrderIntent(database, intent, 2)).toThrow();
  });

  test("restart restores partial fill progress and applies only the new cumulative delta", () => {
    const database = new Database(":memory:");
    database.exec(
      "CREATE TABLE live_order_intents (client_order_id TEXT PRIMARY KEY,symbol TEXT NOT NULL,side TEXT NOT NULL,quantity REAL NOT NULL,state TEXT NOT NULL,exchange_order_id TEXT,applied_quantity REAL NOT NULL DEFAULT 0,updated_at INTEGER NOT NULL)",
    );
    insertOrderIntent(
      database,
      { clientOrderId: "partial-1", symbol: "BTCUSDT", side: "buy", quantity: 5, state: "PARTIAL" },
      1,
    );
    database.prepare("UPDATE live_order_intents SET applied_quantity=2 WHERE client_order_id=?").run("partial-1");
    const restored = loadPendingOrderIntents(database)[0]!;
    expect(restored.appliedQuantity).toBe(2);
    expect(unappliedFillQuantity(restored.appliedQuantity, 3, restored.quantity)).toBe(1);
    expect(unappliedFillQuantity(3, 3, restored.quantity)).toBe(0);
    expect(unappliedFillQuantity(3, 9, restored.quantity)).toBe(2);
  });
});
