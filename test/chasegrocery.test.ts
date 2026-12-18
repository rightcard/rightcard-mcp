// Chase Freedom's grocery quarter leaves out Walmart and Target (Dec 17 2026,
// a "9%" at Walmart Neighborhood Market). Mirrors ChaseGroceryQuarterTests.
import { describe, it, expect } from "vitest";
import { recommend, quarterExcludesStore } from "../src/engine.js";
import { makeValuation } from "../src/valuation.js";
import type { CreditCard, Override } from "../src/model.js";

const card = (id: string, name: string, general: number): CreditCard => ({ id, displayName: name, issuer: "Test",
  rewardCurrency: "cashback", multipliers: { general } as any });
const flex = card("chase_freedom_flex", "Chase Freedom Flex", 1);
const dc = card("citi_double_cash", "Citi Double Cash", 2);
const q: Override = { id: "q", cardId: "chase_freedom_flex", category: "grocery", bonusRate: 5,
  startDate: "2026-10-01", endDate: "2026-12-31", requiresActivation: true, label: "5% grocery (Q4 2026)" } as any;
const ask = (store: string | null, merchantType: string | null = null) => recommend({ cards: [flex, dc],
  category: "grocery", merchantName: store, merchantType, overrides: [q], valuation: makeValuation("cash"),
  now: new Date("2026-12-17T17:00:00Z") } as any) as any;

describe("Chase grocery quarter skips Walmart and Target", () => {
  it("names only Walmart, Target and big-box store types", () => {
    expect(quarterExcludesStore(q, "Walmart Neighborhood Market", null)).toBe(true);
    expect(quarterExcludesStore(q, "Target", null)).toBe(true);
    expect(quarterExcludesStore(q, "Some Store", "warehouse_club")).toBe(true);
    expect(quarterExcludesStore(q, "Kroger", "supermarket")).toBe(false);
    expect(quarterExcludesStore(q, "Targeted Nutrition", null)).toBe(false);
    expect(quarterExcludesStore(q, null, null)).toBe(false);
    expect(quarterExcludesStore({ ...q, cardId: "discover_it" }, "Walmart", null)).toBe(true);
    expect(quarterExcludesStore({ ...q, cardId: "some_other_card" }, "Walmart", null)).toBe(false);
  });
  it("Walmart Neighborhood Market answers the 2% card", () => {
    const r = ask("Walmart Neighborhood Market", "supermarket");
    expect(r.cardId).toBe("citi_double_cash");
    expect(r.rateDisplay).toBe("2%");
  });
  it("a real grocery store and the Grocery tap keep the quarter", () => {
    expect(ask("Kroger", "supermarket").rateDisplay).toBe("5%");
    expect(ask(null).rateDisplay).toBe("5%");
  });
});
