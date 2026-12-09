import type { OrderState } from "./types";

export type { OrderState } from "./types";

const terminal = new Set<OrderState>(["FILLED", "CANCELLED", "REJECTED"]);

export function transitionOrderState(current: OrderState, incoming: OrderState): OrderState {
  if (terminal.has(current)) 
    return current;
  if (incoming === "UNKNOWN") 
    return current === "NEW" ? "UNKNOWN" : current;
  if (current === "UNKNOWN" && incoming === "NEW") 
    return current;

  const rank: Record<Exclude<OrderState, "FILLED" | "CANCELLED" | "REJECTED" | "UNKNOWN">, number> = {
    NEW: 0,
    ACKED: 1,
    PARTIAL: 2,
  };

  if (incoming === "FILLED" || incoming === "CANCELLED" || incoming === "REJECTED") 
    return incoming;
  if (current === "UNKNOWN") 
    return incoming;

  return rank[incoming as keyof typeof rank] >= rank[current as keyof typeof rank] ? incoming : current;
}
