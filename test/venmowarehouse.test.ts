// Venmo's Groceries pick counts wholesale clubs (venmo.com, Dec 5 2026).
// Mirrors RightCardTests/VenmoWarehouseClubTests.swift.
import { describe, it, expect } from "vitest";
import { recommend } from "../src/engine.js";
import { makeValuation } from "../src/valuation.js";
import type { CreditCard, SpendCategory } from "../src/model.js";

const NOW = new Date("2026-12-05T12:00:00Z");
const card = (id: string, general: number): CreditCard =>
  ({ id, displayName: id, issuer: null, rewardCurrency: "cashback", multipliers: { general }, network: "visa" });

function run(picks: SpendCategory[], merchantType: string, id = "venmo_credit_card") {
  return recommend({ cards: [card(id, 1), card("flat_two", 2)], category: "general", subKey: null,
                     merchantName: "Costco", merchantType, overrides: [],
                     valuation: makeValuation("cash"), now: NOW,
                     cardConfigs: { [id]: new Set(picks) } });
}

describe("venmo groceries at warehouse clubs", () => {
  it("pays 3% at a warehouse club when Groceries is picked", () => {
    const r = run(["grocery"], "warehouse_club");
    expect(r?.cardId).toBe("venmo_credit_card");
    expect(r?.rateDisplay).toBe("3%");
    expect(r?.reason).toContain("Grocery");
  });
  it("another pick does not", () => {
    expect(run(["dining"], "warehouse_club")?.cardId).toBe("flat_two");
  });
  it("a superstore does not", () => {
    expect(run(["grocery"], "superstore")?.cardId).toBe("flat_two");
  });
});
