// Standing category caps (Oct 14 2026). Mirrors StandingCapTests in the iOS
// app: the same cap table and the same sentences. The parity golden never
// carries cap lines, so without this file the two engines could drift.
import { describe, it, expect } from "vitest";
import { recommend } from "../src/engine.js";
import { makeValuation } from "../src/valuation.js";
import type { CreditCard } from "../src/model.js";

const card = (id: string, name: string, mults: Record<string, number>): CreditCard =>
  ({ id, displayName: name, issuer: null, rewardCurrency: "cashback", multipliers: mults as any });
const now = new Date("2026-10-12T12:00:00Z");
const bcp = card("amex_blue_cash_preferred", "Blue Cash Preferred", { general: 1, grocery: 6, gas: 3 });
const cfu = card("cfu", "Chase Freedom Unlimited", { general: 1.5, dining: 3 });
const ask = (cards: CreditCard[], category: any) =>
  recommend({ cards, category, overrides: [], valuation: makeValuation("cash"), now });

describe("standing caps", () => {
  it("states the cap and the card after it", () => {
    const r = ask([bcp, cfu], "grocery");
    expect(r?.capLimit).toBe("6% on your first $6,000 a year, then 1%.");
    expect(r?.afterLimit).toBe("After that: Chase Freedom Unlimited, 1.5%.");
  });
  it("says nothing on an uncapped rate", () => {
    expect(ask([bcp, cfu], "gas")?.capLimit ?? null).toBeNull();
  });
  it("names a shared cap's categories and the rate after", () => {
    const b = card("marriott_boundless", "Marriott Bonvoy Boundless", { general: 2, grocery: 3, gas: 3, dining: 3 });
    expect(ask([b], "dining")?.capLimit).toBe("3% on your first $6,000 a year across dining, gas, and grocery, then 2%.");
  });
  it("Hilton Business: 5x on the first $100,000 a year, then 3x", () => {
    const hb: CreditCard = { id: "american_express_hilton_honors_american_express_business_card",
      displayName: "Hilton Honors Business", issuer: "American Express", rewardCurrency: "points",
      multipliers: { general: 5 } as any };
    const r = recommend({ cards: [hb], category: "general", overrides: [], valuation: makeValuation("smart"), now });
    expect(r?.capLimit).toBe("2% on your first $100,000 a year, then 1.2%.");
  });
  it("Business Altitude Connect: 4x on travel and gas, $150,000 a year, then 1x", () => {
    const b = card("u_s_bank_u_s_bank_business_altitude_connect_visa_signature",
      "U.S. Bank Business Altitude Connect", { general: 1, gas: 4, travel: 4, dining: 2 });
    expect(ask([b], "gas")?.capLimit).toBe("4% on your first $150,000 a year across gas and travel, then 1%.");
    expect(ask([b], "dining")?.capLimit ?? null).toBeNull();
  });
  it("Truist Enjoy Cash shares $1,000 a month", () => {
    const t = card("truist_truist_enjoy_cash_credit_card", "Truist Enjoy Cash (3%-2%-1%)", { general: 1, gas: 3, grocery: 2 });
    expect(ask([t], "gas")?.capLimit).toBe("3% on your first $1,000 each month across gas and grocery, then 1%.");
  });
  it("Southwest Premier Business shares $8,000 a card year", () => {
    const s = card("chase_southwest_rapid_rewards_premier_business_credit_card", "Southwest Premier Business", { general: 1, gas: 2, dining: 2 });
    expect(ask([s], "dining")?.capLimit).toBe("2% on your first $8,000 a year across dining and gas, then 1%.");
  });
  it("Costco Business gas stops at $7,000", () => {
    const c = card("citi_costco_anywhere_visa_business_card_by_citi", "Costco Anywhere Visa Business", { general: 1, gas: 4 });
    expect(ask([c], "gas")?.capLimit).toBe("4% on your first $7,000 a year, then 1%.");
  });
  it("a quarterly shared cap", () => {
    const c = card("discover_discover_it_chrome", "Discover it Chrome", { general: 1, gas: 2, dining: 2 });
    expect(ask([c], "gas")?.capLimit).toBe("2% on your first $1,000 each quarter across dining and gas, then 1%.");
  });
});
