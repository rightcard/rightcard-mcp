// Brand-only rewards count only at their brand (Dec 6 2026). Mirrors
// RightCardTests/BrandOnlyRewardsTests.swift.
import { describe, it, expect } from "vitest";
import { recommend } from "../src/engine.js";
import { makeValuation } from "../src/valuation.js";
import type { CreditCard } from "../src/model.js";

const NOW = new Date("2026-12-06T12:00:00Z");
const AE = "synchrony_american_eagle_real_rewards_visa";
const card = (id: string, general: number): CreditCard =>
  ({ id, displayName: id, issuer: null, rewardCurrency: "cashback", multipliers: { general }, network: "visa" });
const ov = (store: string) => ({ id: store, card_id: AE, category: "general", bonus_rate: 16,
  start_date: "2020-01-01", end_date: "2099-12-31", requires_activation: false, label: "Real Rewards", merchant: store });
const run = (merchantName: string | null, cards = [card(AE, 2), card("flat", 1.5)]) =>
  recommend({ cards, category: "general", subKey: null, merchantName, overrides: [ov("American Eagle"), ov("Aerie")] as any,
              valuation: makeValuation("cash"), now: NOW });

describe("brand-only rewards", () => {
  it("another card wins away from the brand, with a note", () => {
    const r = run("Old Navy");
    expect(r?.cardId).toBe("flat");
    expect(r?.breakdownLines.some((l) => l.includes("American Eagle rewards"))).toBe(true);
  });
  it("still wins at its brand", () => {
    expect(run("Aerie")?.cardId).toBe(AE);
  });
  it("answers when it is the only card", () => {
    expect(run("Old Navy", [card(AE, 2)])?.cardId).toBe(AE);
  });
});
