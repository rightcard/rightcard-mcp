// Mirrors MerchantYieldEngine (BASE-RATE mode only — offers live on the phone, never here).
import {
  ALL_CATEGORIES, CATEGORY_DISPLAY, capCovers, categoryStoreTypes, isPermanentMerchantBenefit, multiplier, requiresApplePay, overrideIsActive, rotatingCap, standingCaps, storeTypes,
  type CreditCard, type Override, type SpendCategory,
  BRAND_ONLY_REWARDS,
} from "./model.js";
import { merchantMatchesCoBrandBenefit, offerMatches } from "./matching.js";
import { specFor, secondTierKey, secondTierSpec, alsoPaysCategory, type ConfigurableCardSpec } from "./configurable.js";
import {
  basisLabel, cashOutCPP, centsPerPoint, earnUnitLabel, effectiveProgram, fmt1, fmtRate, valuesPointsAboveCash,
  withPooling, type RewardProgram, type Valuation,
} from "./valuation.js";

export interface SubcategoryBest { label: string; cardName: string; rate: string }

export interface Recommendation {
  cardId: string;
  cardName: string;
  rateDisplay: string;
  valueCaption: string;
  reason: string;
  breakdownLines: string[];
  loggableRate: number | null;
  valueMath: string | null;
  valueMathShort: string | null;
  valuationBasis: string | null;
  valuationMode: Valuation["mode"];
  tieNote: string | null;
  portalNote: string | null;
  subcategoryBreakdown: SubcategoryBest[];
  /** set by the caller from the directory (exclusionCaveat) */
  caveat?: string | null;
  /** The winning rotating quarter's limit and who wins after it (app: CapInfo). */
  capLimit?: string | null;
  afterLimit?: string | null;
  /** The store's register refuses every card in the wallet (Costco takes Visa
   *  only and none is a Visa). Then `caveat` is set by the engine and wins
   *  over the directory's caveat. Mirrors RecommendationContext. */
  walletRefusedAtRegister?: boolean;
}

export interface RecommendInput {
  cards: CreditCard[];
  category: SpendCategory;
  subKey?: string | null;
  merchantName?: string | null;
  overrides: Override[];
  valuation: Valuation;
  cardConfigs?: Record<string, Set<SpendCategory>>;
  now: Date;
  strictMerchantMatch?: boolean;
  /** Register network lock (Costco = visa-only). null/undefined = no restriction. */
  acceptedNetworks?: Set<string> | null;
  /** The directory row's merchant_type, so a store-type quarter can apply. */
  merchantType?: string | null;
}

/** Where the quarter is turned on. Mirrors MerchantYieldEngine.activationApp. */
export function activationApp(issuer: string): string {
  return issuer.toLowerCase().includes("discover") ? "Capital One or Discover" : issuer;
}

// ── formatting (Swift twins) ──
/** A card network as people write it (mirrors MerchantYieldEngine.networkName). */
export function networkName(raw: string): string {
  switch (raw.toLowerCase()) {
    case "visa": return "Visa";
    case "mastercard": return "Mastercard";
    case "amex": case "american express": return "American Express";
    case "discover": return "Discover";
    default: return raw.charAt(0).toUpperCase() + raw.slice(1);
  }
}

/** "A", "A and B", "A, B, and C" (en ListFormatter). */
function listJoin(items: string[]): string {
  if (items.length <= 1) return items.join("");
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

export function formatPercent(v: number): string {
  return v === Math.round(v) ? `${Math.round(v)}%` : `${fmtRate(v)}%`;
}
export function formatMultiplier(v: number): string {
  return v === Math.round(v) ? `${Math.round(v)}x` : `${fmtRate(v)}x`;
}

/** shortName: trim issuer/boilerplate so a card name fits a one-line note. */
function shortName(name: string): string {
  let s = name;
  for (const term of ["American Express", "Bank of America", "Wells Fargo", "Capital One", "Credit Card", " Card", "®", "™"]) {
    s = s.split(term).join(term === "American Express" ? "Amex" : "");
  }
  return s.trim();
}

const TRANSFERABLE = new Set<RewardProgram>(["amexMR", "chaseUR", "capOneMiles", "citiTYP", "wellsFargo"]);

function optionalityRank(card: CreditCard, v: Valuation): number {
  const program = effectiveProgram(v, card);
  const isTransferable = TRANSFERABLE.has(program);
  const isCash = program === "cash";
  if (v.mode === "smart") return isTransferable ? 2 : (isCash ? 0 : 1);
  if (!isCash && cashOutCPP(program) >= 1.0) return 3;
  if (isCash) return 2;
  return isTransferable ? 1 : 0;
}

const PREMIUM_NEEDLES = [
  "sapphire reserve", "sapphire preferred", "venture x", "platinum card",
  "gold card", "amex gold", "strata premier", "strata elite", "citi premier", "prestige",
  "ritz-carlton", "aspire", "altitude reserve", "brilliant",
];
/** Mirrors MerchantYieldEngine.benefitCategoryFits (Nov 10 2026): a store
 *  benefit stored under a category other than "general" pays only on that
 *  category there (Costco Anywhere Visa's 5% on gas at Costco). */
/** Mirrors MerchantYieldEngine.sharesCategoryCap: a category-scoped store
 *  benefit shares that category's standing cap (Costco Visa 5% + 4% gas). */
function sharesCategoryCap(o: Override | null | undefined, now: Date): boolean {
  if (!o) return true;
  const key = o.category.trim().toLowerCase();
  return isPermanentMerchantBenefit(o, now) && key !== "general" && (ALL_CATEGORIES as string[]).includes(key);
}
function benefitCategoryFits(o: Override, category: SpendCategory): boolean {
  const key = o.category.trim().toLowerCase();
  if (key === "general" || !(ALL_CATEGORIES as string[]).includes(key)) return true;
  return key === category;
}
function premiumRank(card: CreditCard): number {
  const n = card.displayName.toLowerCase();
  return PREMIUM_NEEDLES.some((x) => n.includes(x)) ? 1 : 0;
}
/** Mirrors MerchantYieldEngine.premiumFeeOrder (Nov 10 2026): between two
 *  premium cards, the higher annual fee wins; an unverified fee counts lowest;
 *  null = this rule doesn't decide. */
function premiumFeeOrder(a: CreditCard, b: CreditCard): boolean | null {
  if (premiumRank(a) !== 1 || premiumRank(b) !== 1) return null;
  const fa = a.annualFee ?? -1, fb = b.annualFee ?? -1;
  return fa === fb ? null : fa > fb;
}

function tieNote(winner: CreditCard, runnerUp: CreditCard, value: number, v: Valuation): string {
  const rate = formatPercent(value);
  const other = shortName(runnerUp.displayName);
  const win = shortName(winner.displayName);
  const wRank = optionalityRank(winner, v), rRank = optionalityRank(runnerUp, v);
  if (wRank > rRank) {
    const winProgram = effectiveProgram(v, winner);
    if (v.mode === "cash" && winProgram !== "cash" && cashOutCPP(winProgram) >= 1.0) {
      return `${other} also earns ${rate} here. We picked ${win} because its points cash out the same and can be worth more for travel.`;
    }
    const smart: Valuation = { mode: "smart", pooledPrograms: v.pooledPrograms };
    if (v.mode === "cash" && centsPerPoint(smart, runnerUp) > 1.0) {
      return `${other} also earns ${rate} here. Its points can be worth more for travel, so try Points & miles.`;
    }
    if (v.mode === "smart") return `${other} also earns ${rate} here. We picked ${win} for transfer flexibility.`;
    return winner.rewardCurrency === "cashback"
      ? `${other} also earns ${rate} here. We picked ${win} for guaranteed cash back.`
      : `${other} also earns ${rate} here. We picked ${win} because its rewards cash out for more.`;
  }
  if (premiumRank(winner) > premiumRank(runnerUp)) {
    return `${other} also earns ${rate} here. We picked ${win} for its purchase protection.`;
  }
  if (premiumFeeOrder(winner, runnerUp) === true) {
    return `${other} also earns ${rate} here. We picked ${win} because its higher annual fee comes with more benefits.`;
  }
  return `${other} also earns ${rate} here. Either one works.`;
}

interface PortalBonus { needles: string[]; rate: number; portal: string; premium: boolean }
const PORTAL_BONUSES: PortalBonus[] = [
  { needles: ["sapphire reserve"], rate: 10, portal: "Chase Travel", premium: true },
  { needles: ["sapphire preferred"], rate: 5, portal: "Chase Travel", premium: true },
  { needles: ["freedom flex", "freedom unlimited"], rate: 5, portal: "Chase Travel", premium: false },
  { needles: ["venture x"], rate: 10, portal: "Capital One Travel", premium: true },
  { needles: ["venture"], rate: 5, portal: "Capital One Travel", premium: false },
  // Strata Elite: 12x hotels, cars, attractions on cititravel.com (mirrors Swift, Nov 11 2026).
  { needles: ["strata elite"], rate: 12, portal: "Citi Travel", premium: true },
  { needles: ["strata premier", "citi premier"], rate: 10, portal: "Citi Travel", premium: true },
  { needles: ["platinum card", "amex platinum", "american express platinum"], rate: 5, portal: "Amex Travel", premium: true },
];
function portalBonus(card: CreditCard): PortalBonus | null {
  const hay = (card.id + " " + card.displayName).toLowerCase();
  return PORTAL_BONUSES.find((pb) => pb.needles.some((n) => hay.includes(n))) ?? null;
}
function portalNote(cards: CreditCard[], recommended: CreditCard): string | null {
  let best: { card: CreditCard; pb: PortalBonus } | null = null;
  for (const card of cards) {
    const pb = portalBonus(card);
    if (!pb) continue;
    let better: boolean;
    if (best === null) better = true;
    else if (pb.rate !== best.pb.rate) better = pb.rate > best.pb.rate;
    else better = pb.premium && !best.pb.premium;
    if (better) best = { card, pb };
  }
  if (!best) return null;
  const everyday = multiplier(recommended, "travel", null);
  if (!(best.pb.rate > everyday)) return null;
  return `Booking through ${best.pb.portal}? ${shortName(best.card.displayName)} earns up to ${formatMultiplier(best.pb.rate)} there.`;
}

// Stores a bank leaves out of a rotating category. Chase's Q4 2026 and Q1
// 2027 announcements: "grocery stores (excluding Walmart® and Target®)", and
// the footnote leaves out wholesale clubs, warehouse clubs and discount
// stores. Discover's Q1 2027 terms: "All purchases made from Walmart or
// Target are not eligible." Mirrors MerchantYieldEngine.quarterExcludesStore
// (Dec 17 2026).
const QUARTER_STORE_EXCLUSIONS: { cards: ReadonlySet<string>; category: string }[] = [
  { cards: new Set(["chase_freedom", "chase_freedom_flex",
    "discover_it", "discover_discover_it_student_cash_back", "discover_nhl_credit_card"]), category: "grocery" },
];

export function quarterExcludesStore(o: Override, merchantQuery: string | null,
                                     merchantType: string | null): boolean {
  const cat = o.category.toLowerCase();
  if (!QUARTER_STORE_EXCLUSIONS.some((x) => x.cards.has(o.cardId) && x.category === cat)) return false;
  const t = merchantType?.toLowerCase();
  if (t && ["superstore", "warehouse_club", "discount"].includes(t)) return true;
  if (!merchantQuery) return false;
  const first = merchantQuery.toLowerCase().split(/[^\p{L}]+/u).find((w) => w !== "") ?? "";
  return first === "walmart" || first === "target";
}

interface Applied { rate: number; override: Override | null; configured: ConfigurableCardSpec | null }
const NO_CAPS: ReadonlySet<string> = new Set();

function appliedRate(card: CreditCard, category: SpendCategory, subKey: string | null, merchantQuery: string | null,
                     overrides: Override[], cardConfigs: Record<string, Set<SpendCategory>>, now: Date, strict: boolean,
                     merchantType: string | null = null, usedUp: ReadonlySet<string> = NO_CAPS): Applied {
  let rate = multiplier(card, category, subKey);
  let winningOverride: Override | null = null;
  let winningConfig: ConfigurableCardSpec | null = null;
  for (const o of overrides) {
    if (o.cardId !== card.id || !overrideIsActive(o, now)) continue;
    let matches: boolean;
    if (o.merchant && o.merchant !== "") {
      if (!merchantQuery || merchantQuery === "") continue;
      matches = isPermanentMerchantBenefit(o, now)
        ? merchantMatchesCoBrandBenefit(o.merchant, merchantQuery) && benefitCategoryFits(o, category)
        : offerMatches(o.merchant, merchantQuery, strict);
    } else if (storeTypes(o)) {
      // A store-type quarter (Discover's entertainment): only a store the
      // directory files under one of its types.
      // A category tap has no store: it matches when the category IS that
      // kind of store (mirrors MerchantYieldEngine, Oct 24 2026).
      const types = storeTypes(o)!;
      if (merchantType) {
        if (!types.includes(merchantType.toLowerCase())) continue;
      } else {
        if (merchantQuery && merchantQuery !== "") continue;
        if (!categoryStoreTypes(category).some((t) => types.includes(t))) continue;
      }
      matches = true;
    } else {
      matches = o.category.trim().toLowerCase() === category
        && !quarterExcludesStore(o, merchantQuery, merchantType);
    }
    if (matches && o.bonusRate > rate) { rate = o.bonusRate; winningOverride = o; winningConfig = null; }
    else if (matches && o.bonusRate === rate && merchantQuery && o.merchant && winningOverride?.merchant
             && closerBenefit(o.merchant, winningOverride.merchant, merchantQuery)) {
      // Same rate, closer name: "Marriott" names Marriott, not TownePlace
      // Suites by Marriott. Mirrors MerchantYieldEngine (Oct 21 2026).
      winningOverride = o;
    }
  }
  const spec = specFor(card);
  if (spec && spec.eligible.includes(category) && cardConfigs[card.id]?.has(category) && spec.bonusRate > rate) {
    rate = spec.bonusRate; winningConfig = spec; winningOverride = null;
  }
  // …or a pick the bank says also covers this kind of store (Venmo
  // Groceries at warehouse clubs like Costco).
  if (!winningConfig && spec && alsoPaysCategory(spec, cardConfigs[card.id] ?? new Set(), category, merchantType)
      && spec.bonusRate > rate) {
    rate = spec.bonusRate; winningConfig = spec; winningOverride = null;
  }
  const second = spec ? secondTierSpec(spec) : null;
  if (second && second.eligible.includes(category) && cardConfigs[secondTierKey(card.id)]?.has(category)
      && second.bonusRate > rate) {
    rate = second.bonusRate; winningConfig = second; winningOverride = null;
  }
  // A standing cap marked used up pays its "after" rate (mirrors the app).
  if (sharesCategoryCap(winningOverride, now) && usedUp.size > 0) {
    for (const cap of standingCaps(card.id)) {
      if (usedUp.has(`${card.id}|std|${cap.id}`) && capCovers(cap, category, !!winningConfig)) {
        const after = cap.after ?? multiplier(card, "general", null);
        if (rate > after) { rate = after; winningConfig = null; winningOverride = null; }
      }
    }
  }
  return { rate, override: winningOverride, configured: winningConfig };
}

/** MerchantYieldEngine.benefitCloseness: exact name first, then the fewest
 *  words, the shortest, then A–Z. True when `a` is closer than `b`. */
function closerBenefit(a: string, b: string, query: string): boolean {
  const plain = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((t) => t.length > 0).join(" ");
  const key = (n: string): [number, number, number, string] => {
    const p = plain(n);
    return [p === plain(query) ? 0 : 1, p.split(" ").length, [...p].length, p];
  };
  const x = key(a), y = key(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return (x[i] as number) < (y[i] as number);
  return x[3] < y[3];
}

interface Winner { card: CreditCard; earn: number; valueCents: number; override: Override | null; configured: ConfigurableCardSpec | null; tieNote: string | null }

function bestBaseCard(cards: CreditCard[], category: SpendCategory, subKey: string | null, merchantQuery: string | null,
                      overrides: Override[], cardConfigs: Record<string, Set<SpendCategory>>, v: Valuation, now: Date, strict: boolean,
                      merchantType: string | null = null, usedUp: ReadonlySet<string> = NO_CAPS): Winner | null {
  const candidates = cards.map((card) => {
    const a = appliedRate(card, category, subKey, merchantQuery, overrides, cardConfigs, now, strict, merchantType, usedUp);
    return { card, earn: a.rate, value: a.rate * centsPerPoint(v, card), override: a.override, configured: a.configured };
  });
  if (candidates.length === 0) return null;
  const maxValue = Math.max(...candidates.map((c) => c.value));
  // A card with NO spending limit on this rate beats one that stops paying it
  // after $X (mirrors MerchantYieldEngine.rateIsCapped, Oct 22 2026).
  const capped = (c: typeof candidates[number]): boolean => {
    if (c.override && !sharesCategoryCap(c.override, now)) {
      return c.override.requiresActivation && !isPermanentMerchantBenefit(c.override, now) && rotatingCap(c.card.id) !== null;
    }
    const cap = standingCaps(c.card.id).find((x) => capCovers(x, category, !!c.configured));
    if (!cap) return false;
    const after = cap.after ?? multiplier(c.card, "general", null);
    return !usedUp.has(`${c.card.id}|std|${cap.id}`) && after < c.earn - 0.0001;
  };
  const tied = candidates.filter((c) => Math.abs(c.value - maxValue) < 0.0001).sort((a, b) => {
    const ca = capped(a), cb = capped(b);
    if (ca !== cb) return ca ? 1 : -1;
    const ra = optionalityRank(a.card, v), rb = optionalityRank(b.card, v);
    if (ra !== rb) return rb - ra;
    const pa = premiumRank(a.card), pb = premiumRank(b.card);
    if (pa !== pb) return pb - pa;
    const fee = premiumFeeOrder(a.card, b.card);
    if (fee !== null) return fee ? -1 : 1;
    return a.card.displayName.localeCompare(b.card.displayName, "en", { sensitivity: "accent" });
  });
  const w = tied[0];
  if (!w) return null;
  const note = tied.length < 2 ? null
    : (!capped(w) && capped(tied[1]))
      ? `${shortName(tied[1].card.displayName)} also earns ${formatPercent(w.value)} here, but only up to a spending limit. We picked ${shortName(w.card.displayName)} because it has no limit.`
      : tieNote(w.card, tied[1].card, w.value, v);
  return { card: w.card, earn: w.earn, valueCents: w.value, override: w.override, configured: w.configured, tieNote: note };
}

function rateContext(card: CreditCard, earn: number, valueCents: number, override: Override | null,
                     configured: ConfigurableCardSpec | null, v: Valuation, category: SpendCategory, now: Date,
                     chosenCategoryCount: number, storeName: string | null = null,
                     paidVia: SpendCategory | null = null): Recommendation {
  const valueStr = formatPercent(valueCents);
  // "everyday purchases", not "general" — mirrors SpendCategory.inSentence
  // in the app (Oct 8 2026).
  // "online shopping" too: "Rate on online: 2%" read as a typo (Oct 31 2026).
  const cat = category === "general" ? "everyday purchases"
    : category === "online" ? "online shopping" : CATEGORY_DISPLAY[category].toLowerCase();
  const disp = CATEGORY_DISPLAY[paidVia ?? category];
  let reason: string;
  let applePayCaveat: string | null = null;
  const lines: string[] = [];
  const pointsAbove = valuesPointsAboveCash(v, card) && card.rewardCurrency !== null;

  if (configured) {
    const bonusStr = formatPercent(configured.bonusRate);
    reason = `${card.displayName} is your choose-your-category card. You set ${disp} for ${bonusStr}, the most in your wallet here.`;
    if (paidVia) {
      lines.push(`This card's ${disp} bonus also counts at warehouse clubs like Costco.`);
    } else if (chosenCategoryCount > configured.slots) {
      reason += ` You hold more than one. Use the copy you set for ${disp}.`;
      lines.push(`${bonusStr} on ${disp} · your chosen category (the ${disp} copy)`);
    } else {
      lines.push(`${bonusStr} on ${disp} · your chosen category`);
    }
    if (!paidVia) lines.push(configured.note);
  } else if (override) {
    // A store-type quarter reads like a merchant one: "at AMC Theatres".
    const scope = override.merchant ? `at ${override.merchant}`
      : (storeTypes(override) && storeName ? `at ${storeName}` : cat);
    if (isPermanentMerchantBenefit(override, now) && override.merchant && requiresApplePay(override)) {
      // Mirrors the Swift engine (Nov 10 2026): Apple Card's 3% at Uber pays
      // only through Apple Pay, so the reason, the line and the caveat say so.
      const plain = formatPercent(multiplier(card, category) * centsPerPoint(v, card));
      reason = `${card.displayName} earns ${valueStr} ${scope} when you pay with Apple Pay, the most in your wallet here.`;
      lines.push(`${valueStr} ${scope} with Apple Pay · card benefit`);
      applePayCaveat = `Pay with Apple Pay to get ${valueStr}. Paid any other way, ${card.displayName} earns ${plain} here.`;
    } else if (isPermanentMerchantBenefit(override, now)) {
      reason = `${card.displayName} earns ${valueStr} ${scope}, the most in your wallet here.`;
      lines.push(`${valueStr} ${scope} · card benefit`);
    } else {
      const what = override.label ?? `${formatPercent(override.bonusRate)} rotating ${scope} bonus`;
      reason = `${card.displayName} has a rotating bonus ${scope === cat ? `on ${cat}` : scope} active right now: ${valueStr} this quarter, the most in your wallet.`;
      lines.push(`Rotating bonus: ${what}`);
    }
    if (pointsAbove) {
      lines.push(`${formatMultiplier(override.bonusRate)} ${earnUnitLabel(v, card)} × ${fmt1(centsPerPoint(v, card))}¢ → ${valueStr} per $1`);
    }
    // Discover's utilities quarter counts bills paid online or by phone only.
    const types = storeTypes(override);
    if (types && (types.includes("utility") || types.includes("telecom"))) {
      // The app shows this in the note box under the answer, not in the reason.
      lines.push("It counts bills paid online or by phone, not payments made in person.");
    }
    if (override.requiresActivation) {
      // Mirrors the Swift engine (Oct 9 2026 wording pass): no issuer on the
      // card → "your bank's app", never the jargon "issuer". Discover accounts
      // are moving to Capital One, so both apps are named (activationApp).
      const owner = card.issuer != null ? activationApp(card.issuer) : "bank's";
      reason += ` Activate it in your ${owner} app to earn the bonus.`;
      lines.push(`⚠︎ Activate this quarter in your ${owner} app`);
    }
  } else if (pointsAbove) {
    const earnStr = formatMultiplier(earn);
    const unit = earnUnitLabel(v, card);
    const cppStr = fmt1(centsPerPoint(v, card));
    reason = `${card.displayName} earns ${earnStr} ${unit} on ${cat}. At ${cppStr}¢ each, that's ${valueStr} per dollar, the most in your wallet.`;
    lines.push(`Earns ${earnStr} ${unit}`);
    lines.push(`Valued at ${cppStr}¢/pt → ${valueStr} per $1`);
  } else {
    reason = `${card.displayName} earns the most for ${cat}: ${valueStr} per dollar.`;
    // Mirrors the Swift engine (Sep 2026): a points/miles card in cash mode
    // still EARNS points — never blur the earn (4x points) with its value (4%).
    if (card.rewardCurrency !== null && card.rewardCurrency !== "cashback") {
      lines.push(category === "general"
        ? `Base rate: ${formatMultiplier(earn)} ${earnUnitLabel(v, card)} → ${valueStr}`
        : `Rate on ${cat}: ${formatMultiplier(earn)} ${earnUnitLabel(v, card)} → ${valueStr}`);
    } else {
      lines.push(category === "general" ? `Base rate: ${valueStr}` : `Rate on ${cat}: ${valueStr}`);
    }
  }

  let caption = configured ? "your bonus category · value per $1"
    : override && isPermanentMerchantBenefit(override, now) ? "card benefit · value per $1"
    : override ? "rotating bonus · value per $1" : "value per $1";
  let valueMath: string | null = null;
  let valueMathShort: string | null = null;
  if (pointsAbove) {
    caption = `${formatMultiplier(earn)} ${earnUnitLabel(v, card)} · ${caption}`;
    const effectiveEarn = configured?.bonusRate ?? override?.bonusRate ?? earn;
    const cpp = centsPerPoint(v, card);
    valueMath = `${formatMultiplier(effectiveEarn)} ${earnUnitLabel(v, card)} × ${fmt1(cpp)}¢ = ${fmt1(effectiveEarn * cpp)}¢ per $1`;
    const cppShort = cpp === Math.round(cpp) ? `${Math.round(cpp)}¢` : `${fmt1(cpp)}¢`;
    valueMathShort = `${formatMultiplier(effectiveEarn)} pts × ${cppShort}`;
  }
  return {
    cardId: card.id, cardName: card.displayName, rateDisplay: valueStr, valueCaption: caption, reason,
    breakdownLines: lines, loggableRate: valueCents, valueMath, valueMathShort,
    valuationBasis: basisLabel(v, card), valuationMode: v.mode, tieNote: null, portalNote: null, subcategoryBreakdown: [],
    ...(applePayCaveat ? { caveat: applePayCaveat } : {}),
  };
}

function subcategoryBreakdown(cards: CreditCard[], category: SpendCategory, overrides: Override[],
                              cardConfigs: Record<string, Set<SpendCategory>>, v: Valuation, now: Date): SubcategoryBest[] {
  // Travel also lists "Other travel" (the category's own rate), mirroring the
  // Swift engine: a wallet whose flights and hotels go to one card still
  // shows the split when everything else in travel goes to another.
  let subs: [string | null, string][];
  if (category === "grocery") subs = [["in_store", "In a store"], ["online", "Online / delivery"]];
  else if (category === "travel") subs = [["flight", "Flights"], ["hotel", "Hotels"], [null, "Other travel"]];
  else if (category === "phone_internet") subs = [["phone", "Phone plans"], ["internet", "Internet & cable"]];
  else return [];
  const rows: SubcategoryBest[] = [];
  for (const [key, label] of subs) {
    const w = bestBaseCard(cards, category, key, null, overrides, cardConfigs, v, now, false);
    if (!w) continue;
    rows.push({ label, cardName: w.card.displayName, rate: formatPercent(w.valueCents) });
  }
  const distinct = new Set(rows.map((r) => `${r.cardName}|${r.rate}`));
  return distinct.size > 1 ? rows : [];
}

/** MerchantYieldEngine.recommend — base-rate mode (offers: []) */
export function recommend(input: RecommendInput): Recommendation | null {
  const { category, overrides, now } = input;
  let cards = input.cards;
  if (cards.length === 0) return null;
  // Network-acceptance gate (Costco's Visa-only registers). Mirrors the Swift
  // engine: a KNOWN-incompatible card can't win when a compatible (or
  // unknown-network) card exists; if every card is known-incompatible, the
  // full wallet answers (works on the merchant's site) and the warehouse
  // caveat carries the register story. Unknown (null) network never gates.
  const accepted = input.acceptedNetworks;
  let refusedAtRegister: CreditCard[] = [];
  let walletRefused = false;
  if (accepted && accepted.size > 0) {
    const eligible = cards.filter((c) => {
      const net = c.network?.toLowerCase();
      return net == null || accepted.has(net);
    });
    if (eligible.length > 0) {
      refusedAtRegister = cards.filter((c) => !eligible.includes(c));
      cards = eligible;
    } else {
      walletRefused = true;
    }
  }
  const v = withPooling(input.valuation, cards);
  const cardConfigs = input.cardConfigs ?? {};
  const strict = input.strictMerchantMatch ?? false;
  const subKey = input.subKey ?? null;
  const merchantName = input.merchantName && input.merchantName.trim() !== "" ? input.merchantName : null;
  const query = merchantName ? merchantName.toLowerCase() : null;
  // Brand-only rewards (AE, GM, BJ's…) count only at their brand; away from it
  // another card answers, unless none is left (mirrors MerchantYieldEngine,
  // Dec 6 2026). The MCP has no per-person switch, so this always applies.
  const away = cards.filter((c) => {
    const e = BRAND_ONLY_REWARDS[c.id];
    if (!e) return false;
    if (!query) return true;
    return !e.stores.some((st) => merchantMatchesCoBrandBenefit(st, query));
  });
  let setAside: { card: CreditCard; valueCents: number } | null = null;
  if (away.length > 0 && away.length < cards.length) {
    const best = bestBaseCard(away, category, subKey, query, overrides, cardConfigs, v, now, strict,
                              merchantName ? (input.merchantType ?? null) : null);
    if (best) setAside = { card: best.card, valueCents: best.valueCents };
    cards = cards.filter((c) => !away.includes(c));
  }
  const w = bestBaseCard(cards, category, subKey, query, overrides, cardConfigs, v, now, strict,
                         merchantName ? (input.merchantType ?? null) : null);
  if (!w) return null;
  const ctx = rateContext(w.card, w.earn, w.valueCents, w.override, w.configured, v, category, now,
                          cardConfigs[w.card.id]?.size ?? 0, merchantName,
                          w.configured ? alsoPaysCategory(w.configured, cardConfigs[w.card.id] ?? new Set(), category,
                                                          merchantName ? (input.merchantType ?? null) : null) : null);
  ctx.tieNote = w.tieNote;
  if (setAside && setAside.valueCents > w.valueCents + 0.0001) {
    const e = BRAND_ONLY_REWARDS[setAside.card.id];
    ctx.breakdownLines.push(`${setAside.card.displayName} earns ${formatPercent(setAside.valueCents)} here in ${e.brand} rewards. RightCard counts those only at ${e.brand}. You can change that on the card's page.`);
  }
  // A better card set aside because the register won't take it: say so
  // (mirrors MerchantYieldEngine, Oct 22 2026).
  if (merchantName && refusedAtRegister.length > 0) {
    const refused = bestBaseCard(refusedAtRegister, category, subKey, query, overrides, cardConfigs, v, now, strict,
                                 input.merchantType ?? null);
    if (refused && refused.valueCents > w.valueCents + 0.0001) {
      ctx.reason = `${w.card.displayName} is your best card that works at the ${merchantName} register: ${formatPercent(w.valueCents)} per dollar.`;
    }
  }
  // Every card is refused at the register: say so instead of headlining a
  // card that won't swipe (mirrors MerchantYieldEngine, Oct 24 2026).
  if (merchantName && walletRefused && accepted) {
    const nets = listJoin([...accepted].sort().map(networkName));
    ctx.walletRefusedAtRegister = true;
    ctx.reason = `None of your cards works at the ${merchantName} register. Online, ${w.card.displayName} earns ${formatPercent(w.valueCents)} per dollar.`;
    ctx.caveat = `None of your cards works at the ${merchantName} register. It takes ${nets} only. Online, this is your best card.`;
    ctx.tieNote = null;
  }
  // Rotating limit (mirrors MerchantYieldEngine.capInfo): re-answer without
  // this card's capped quarter rows to name who wins after the limit.
  const o = w.override;
  const cap = rotatingCap(w.card.id);
  if (o && cap && o.requiresActivation && !isPermanentMerchantBenefit(o, now)) {
    const mt = merchantName ? (input.merchantType ?? null) : null;
    const counts = (x: Override) => x.cardId === w.card.id && x.requiresActivation && !isPermanentMerchantBenefit(x, now);
    const without = overrides.filter((x) => !counts(x));
    const own = appliedRate(w.card, category, subKey, query, without, cardConfigs, now, strict, mt).rate * centsPerPoint(v, w.card);
    const next = bestBaseCard(cards, category, subKey, query, without, cardConfigs, v, now, strict, mt);
    const amount = cap.amount.toLocaleString("en-US");
    ctx.capLimit = cap.kind === "spendPerQuarter"
      ? `${formatPercent(w.valueCents)} on your first $${amount} this quarter, then ${formatPercent(own)}.`
      : `${formatPercent(w.valueCents)} until you've earned $${amount} back this year, then ${formatPercent(own)}.`;
    ctx.afterLimit = next && next.card.id !== w.card.id
      ? `After that: ${next.card.displayName}, ${formatPercent(next.valueCents)}.` : null;
  }
  // Standing category cap (mirrors MerchantYieldEngine.standingCapInfo).
  if (sharesCategoryCap(o, now)) {
    const chosen = !!w.configured;
    const capRow = standingCaps(w.card.id).find((c) => capCovers(c, category, chosen));
    const afterEarn = capRow ? (capRow.after ?? multiplier(w.card, "general", null)) : 0;
    if (capRow && afterEarn < w.earn - 0.0001) {
      const mt = merchantName ? (input.merchantType ?? null) : null;
      const rate = formatPercent(w.valueCents);
      const then = formatPercent(afterEarn * centsPerPoint(v, w.card));
      const spend = capRow.limit.toLocaleString("en-US");
      const names = [...capRow.categories].sort().map((c) => CATEGORY_DISPLAY[c].toLowerCase());
      if (capRow.chosen && capRow.categories.length > 0) names.unshift("your chosen category");
      const list = names.length > 1 ? new Intl.ListFormat("en", { type: "conjunction" }).format(names) : null;
      const per = capRow.period === "quarter" ? "each quarter" : capRow.period === "billingCycle" ? "each billing cycle" : capRow.period === "month" ? "each month" : "a year";
      ctx.capLimit = list
        ? `${rate} on your first $${spend} ${per} across ${list}, then ${then}.`
        : `${rate} on your first $${spend} ${per}, then ${then}.`;
      const next = bestBaseCard(cards, category, subKey, query, overrides, cardConfigs, v, now, strict, mt,
                                new Set([`${w.card.id}|std|${capRow.id}`]));
      ctx.afterLimit = next && next.card.id !== w.card.id
        ? `After that: ${next.card.displayName}, ${formatPercent(next.valueCents)}.` : null;
    }
  }
  if (category === "travel") ctx.portalNote = portalNote(cards, w.card);
  if (input.merchantName == null && input.subKey == null) {
    ctx.subcategoryBreakdown = subcategoryBreakdown(cards, category, overrides, cardConfigs, v, now);
  }
  return ctx;
}
