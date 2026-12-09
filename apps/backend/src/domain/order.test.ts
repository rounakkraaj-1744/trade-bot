import { describe, expect, test } from "bun:test";
import { transitionOrderState } from "./order.js";

describe("order state recovery under duplicated and reordered events", () => {
  test("moves forward monotonically through acknowledgement and partial fill", () => {
    expect(transitionOrderState("NEW", "ACKED")).toBe("ACKED");
    expect(transitionOrderState("PARTIAL", "ACKED")).toBe("PARTIAL");
    expect(transitionOrderState("ACKED", "PARTIAL")).toBe("PARTIAL");
  });

  test("terminal exchange state ignores delayed duplicate updates", () => {
    expect(transitionOrderState("FILLED", "PARTIAL")).toBe("FILLED");
    expect(transitionOrderState("CANCELLED", "ACKED")).toBe("CANCELLED");
  });

  test("keeps unknown submissions unresolved until exchange reconciliation", () => {
    expect(transitionOrderState("NEW", "UNKNOWN")).toBe("UNKNOWN");
    expect(transitionOrderState("UNKNOWN", "NEW")).toBe("UNKNOWN");
    expect(transitionOrderState("UNKNOWN", "ACKED")).toBe("ACKED");
  });
});
