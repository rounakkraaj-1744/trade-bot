import type { OrderState } from "../domain/types";

export function orderStateFromExchange(status: string): OrderState | undefined {
  switch (status.toLowerCase()) {
    case "init":
      return "NEW";
    case "open":
      return "ACKED";
    case "partially_filled":
      return "PARTIAL";
    case "filled":
      return "FILLED";
    case "cancelled":
      return "CANCELLED";
    case "rejected":
      return "REJECTED";
    default:
      return undefined;
  }
}
