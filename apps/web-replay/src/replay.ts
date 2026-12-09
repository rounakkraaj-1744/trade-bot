import { TradingEngine } from "../../backend/src/engine/trading-engine.js";
import { buyQuantityForBudget, simulateMarketFill } from "../../backend/src/execution/fills.js";
import { EmaRsiStrategy } from "../../backend/src/strategy/strategy.js";
import type { Candle } from "../../backend/src/domain/candle.js";

const SETTINGS = { fastEMA: 9, slowEMA: 21, rsiPeriod: 14, rsiMin: 50, rsiMax: 68 };
const FILL_MODEL = { feePercent: 0.002, slippagePercent: 0.001, latencyMs: 250, latencySlippagePerSecond: 0.0001 };
const INITIAL_CAPITAL = 5_000;
const ORDER_BUDGET = 100;

interface ReplayTrade {
  side: "BUY" | "SELL";
  time: number;
  price: number;
  quantity: number;
  pnl: number;
}
interface ReplayResult {
  candles: Candle[];
  trades: ReplayTrade[];
  initialCapital: number;
  finalEquity: number;
  winRate: number;
}

function parseCsv(csv: string): Candle[] {
  const lines = csv.trim().split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) throw new Error("CSV must include a header and candle rows");
  const headers = lines[0]!.split(",").map((value) => value.trim().toLowerCase());
  const index = (name: string) => headers.indexOf(name);
  for (const name of ["time", "open", "high", "low", "close", "volume"])
    if (index(name) < 0) throw new Error(`Missing CSV column: ${name}`);
  const candles = lines.slice(1).map((line, rowIndex) => {
    const cells = line.split(",");
    const rawTime = cells[index("time")]?.trim() ?? "";
    const parsedDate = Number(rawTime);
    const time = Number.isFinite(parsedDate) && rawTime !== "" ? parsedDate : Date.parse(rawTime);
    const candle = {
      time,
      open: Number(cells[index("open")]),
      high: Number(cells[index("high")]),
      low: Number(cells[index("low")]),
      close: Number(cells[index("close")]),
      volume: Number(cells[index("volume")]),
    };
    if (
      !Object.values(candle).every(Number.isFinite) ||
      candle.open <= 0 ||
      candle.close <= 0 ||
      candle.high < Math.max(candle.open, candle.close) ||
      candle.low > Math.min(candle.open, candle.close) ||
      candle.volume < 0
    )
      throw new Error(`Invalid candle at CSV row ${rowIndex + 2}`);
    return candle;
  });
  candles.sort((a, b) => a.time - b.time);
  return candles;
}

export function replayCsv(csv: string): ReplayResult {
  const candles = parseCsv(csv);
  const engine = new TradingEngine(new EmaRsiStrategy(SETTINGS), 15 * 60_000);
  const trades: ReplayTrade[] = [];
  let cash = INITIAL_CAPITAL;
  let position: { quantity: number; entryCost: number; entryTime: number } | undefined;

  for (let i = 0; i < candles.length; i++) {
    const candle = candles[i]!;
    const decision = engine.onCandle("REPLAY", candle, { hasPosition: Boolean(position) });
    const next = candles[i + 1];
    if (!next) break;
    if (decision.signal === "BUY" && !position) {
      const quantity = buyQuantityForBudget(Math.min(ORDER_BUDGET, cash), next.open, FILL_MODEL);
      const fill = simulateMarketFill("BUY", next.open, quantity, FILL_MODEL);
      const cost = fill.quoteAmount + fill.fee;
      if (fill.quantity && cost <= cash) {
        cash -= cost;
        position = { quantity: fill.quantity, entryCost: cost, entryTime: next.time };
        trades.push({ side: "BUY", time: next.time, price: fill.price, quantity: fill.quantity, pnl: 0 });
      }
    } else if (decision.signal === "SELL" && position) {
      const fill = simulateMarketFill("SELL", next.open, position.quantity, FILL_MODEL);
      const proceeds = fill.quoteAmount - fill.fee;
      const pnl = proceeds - position.entryCost;
      cash += proceeds;
      trades.push({ side: "SELL", time: next.time, price: fill.price, quantity: fill.quantity, pnl });
      if (fill.remainingQuantity <= 1e-12) position = undefined;
      else
        position = {
          ...position,
          quantity: fill.remainingQuantity,
          entryCost: (position.entryCost * fill.remainingQuantity) / position.quantity,
        };
    }
  }

  if (position && candles.length) {
    const last = candles.at(-1)!;
    const fill = simulateMarketFill("SELL", last.close, position.quantity, FILL_MODEL);
    const proceeds = fill.quoteAmount - fill.fee;
    trades.push({
      side: "SELL",
      time: last.time,
      price: fill.price,
      quantity: fill.quantity,
      pnl: proceeds - position.entryCost,
    });
    cash += proceeds;
  }
  const sells = trades.filter((trade) => trade.side === "SELL");
  return {
    candles,
    trades,
    initialCapital: INITIAL_CAPITAL,
    finalEquity: cash,
    winRate: sells.length ? (sells.filter((trade) => trade.pnl > 0).length / sells.length) * 100 : 0,
  };
}

export function drawChart(svg: SVGSVGElement, result: ReplayResult) {
  svg.replaceChildren();
  const values = result.candles.map((candle) => candle.close);
  if (values.length < 2) return;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const points = values
    .map((value, index) => `${(index / (values.length - 1)) * 980 + 10},${300 - ((value - min) / range) * 280}`)
    .join(" ");
  const line = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
  line.setAttribute("points", points);
  line.setAttribute("fill", "none");
  line.setAttribute("stroke", "#38bdf8");
  line.setAttribute("stroke-width", "2");
  svg.append(line);
  for (const trade of result.trades) {
    const candleIndex = result.candles.findIndex((candle) => candle.time >= trade.time);
    if (candleIndex < 0) continue;
    const circle = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    circle.setAttribute("cx", String((candleIndex / (values.length - 1)) * 980 + 10));
    circle.setAttribute("cy", String(300 - ((trade.price - min) / range) * 280));
    circle.setAttribute("r", "5");
    circle.setAttribute("fill", trade.side === "BUY" ? "#34d399" : "#fb7185");
    svg.append(circle);
  }
}
