// Shared types and constants. Everything in this demo is dummy data.

export type Band = "0-2" | "3-5" | "6-8" | "9-12" | "13+";
export const BANDS: Band[] = ["0-2", "3-5", "6-8", "9-12", "13+"];
// Age ranges are stored in months. The catalogue covers 0-14 years.
export const BAND_MONTHS: Record<Band, [number, number]> = {
  "0-2": [0, 35],
  "3-5": [36, 71],
  "6-8": [72, 107],
  "9-12": [108, 155],
  "13+": [156, 179],
};

export type BudgetCap = 500 | 1000 | 2000 | 5000;
export const BUDGETS: BudgetCap[] = [500, 1000, 2000, 5000];
export const budgetLabel = (b: BudgetCap) => `Up to ₹${b.toLocaleString("en-IN")}`;

export type Recipient = "own" | "gift";
export type Occasion = "birthday" | "festival" | "return_gift";
// Used only to word replies. Never a search filter: the catalogue is not gender-tagged.
export type Gender = "boy" | "girl";

// The slot object is the ONLY thing stored about a chat. No raw text.
export interface Slots {
  age?: Band;
  category?: string;
  budget?: BudgetCap;
  interests?: string[];
  recipient?: Recipient;
  occasion?: Occasion;
  gender?: Gender;
  personalisable?: boolean; // only products the brand can personalise (name chosen on the brand's site)
}

export const CATEGORIES: Record<string, string> = {
  building: "Building & blocks",
  pretend: "Pretend play",
  art: "Art & craft",
  books: "Books",
  outdoor: "Outdoor",
  puzzles: "Puzzles & games",
  music: "Music",
  stem: "Science & STEM",
  soft: "Soft toys",
  sensory: "Sensory",
};

// Controlled vocabulary assigned at curation time (replaces embeddings in V1).
export const INTERESTS: Record<string, string> = {
  dinosaurs: "Dinosaurs",
  animals: "Animals",
  music: "Music",
  art: "Art",
  building: "Building",
  vehicles: "Vehicles",
  space: "Space",
  nature: "Nature",
  stories: "Stories",
  pretend: "Pretend play",
};

export type Status =
  | "discovered"
  | "screened"
  | "selected"
  | "evidence_check"
  | "expert_review"
  | "commercial_onboarding"
  | "published"
  | "suspended";

export const STAGES: Status[] = [
  "discovered",
  "screened",
  "selected",
  "evidence_check",
  "expert_review",
  "commercial_onboarding",
  "published",
];
export const STAGE_LABEL: Record<Status, string> = {
  discovered: "Discovered",
  screened: "Screened",
  selected: "Selected",
  evidence_check: "Evidence check",
  expert_review: "Expert review",
  commercial_onboarding: "Commercial onboarding",
  published: "Published",
  suspended: "Suspended",
};

export type ClaimType = "safety_cert" | "material" | "age_suitability" | "developmental";
export const CLAIM_LABEL: Record<ClaimType, string> = {
  safety_cert: "Safety compliance",
  material: "Materials and finish",
  age_suitability: "Age suitability",
  developmental: "Developmental claim",
};

export type Platform = "shopify" | "schema_org" | "csv" | "custom";

export interface Brand {
  id: string;
  name: string;
  url: string;
  platform: Platform;
  authorisation: { doc: string; grantedOn: string; expiresOn: string } | null;
  terms: string;
}

export interface Product {
  id: string;
  brandId: string;
  name: string;
  sourceUrl: string;
  price: number; // rupees
  priceAsOf: string; // ISO date
  emoji: string;
  sponsored?: { until: string };
  personalisation?: string; // curator note, e.g. "Name printed on the lid, chosen on the brand's site" // paid placement window. Only ever shown if the product already qualifies on merit.
  photo?: string; // product photo URL; required to publish. Optional only so older saved data still loads.
  color: string;
  category: string;
  ageMin: number; // months
  ageMax: number; // months
  interests: string[];
  material: string;
  pieces: string;
  availability: string;
  cleaning: string;
  shortDesc: string;
  status: Status;
  lastCheckedAt: string;
  suspendedReason?: string;
  giftable: boolean;
  boost: number; // curator boost 0-10
  synthetic?: true; // generated test product (lib/synthetic.ts). Dummy data: never export to a production database.
  // What the "live brand page" currently says. Used only by the scraper demo.
  live: { price: number; availability: string; http: number };
}

export interface Evidence {
  id: string;
  productId: string;
  type: ClaimType;
  claimText: string;
  docName: string;
  issuedOn: string;
  expiresOn: string | null;
  approver: string;
  status: "pending" | "approved" | "rejected";
}

export interface Profile {
  productId: string;
  state: "draft" | "approved";
  intro: string;
  points: { title: string; body: string }[];
  play: { title: string; prompt: string }[];
  playSource?: "product" | "type"; // "type" = general ideas for this kind of toy, labelled as such
  why: string;
  source: string; // who/what wrote it
}

export type ReasonTag = "gift" | "age_fit" | "budget" | "skill" | "interest";
export interface ReasonLine {
  id: string;
  productId: string;
  tag: ReasonTag;
  interest?: string;
  text: string;
  approved: boolean;
}

export type RouteKind = "affiliate" | "referral" | "direct" | "none";
export interface Route {
  productId: string;
  kind: RouteKind;
  status: "active" | "inactive";
  disclosure: string;
  url: string;
}

export interface Diff {
  id: string;
  productId: string;
  field: "price" | "availability";
  oldValue: string;
  newValue: string;
  status: "pending" | "approved" | "rejected";
  at: string;
}

export interface StatusLog {
  id: string;
  productId: string;
  from: Status | null;
  to: Status;
  at: string;
  actor: string;
  skippedReason?: string;
}

export interface RedirectEvent {
  id: string;
  at: string;
  productId: string;
  routeKind: RouteKind;
  position: number;
  sessionId: string;
  chatId?: string; // which chat the click came from, for clicks-per-chat
  source?: "chat" | "wishlist";
  slots: Slots;
}

export interface HistoryEntry {
  id: string;
  at: string;
  slots: Slots;
  productIds: string[];
}

export interface ChildProfile {
  id: string;
  label: string; // "Child 1", "Child 2"… from a fixed list, never a name
  ageBand: Band;
  interests: string[];
  consentId: string;
}
export const CHILD_LABELS = ["Child 1", "Child 2", "Child 3", "Child 4", "Child 5"];
export interface Consent {
  id: string;
  at: string;
  noticeVersion: string;
  noticeHash: string;
  verificationMethod: string;
  withdrawnAt: string | null;
}
export interface User {
  id: string;
  name: string;
  email: string;
}

export interface ScrapeRun {
  id: string;
  at: string;
  brandId: string;
  kind: "refresh" | "single" | "csv";
  lines: string[];
}

export interface Ops {
  llmDisabled: boolean;
  clockOffsetDays: number;
  breakAdapter: boolean;
  guestCap: number;
  userCap: number;
  catalogueVersion: number;
  llmCalls: number;
  llmCostRs: number;
  annotate: boolean;
  inspector: boolean;
  // Result counts. Optional so browsers holding older saved data fall back to the defaults.
  limitSpecific?: number; // age + category known
  limitVague?: number; // anything less specific
  exposureWarnPct?: number; // warn when the top 5 products take more than this share of impressions
  minPerCell?: number; // minimum visible products per age band × category
  dailyCapRs?: number; // model spend per day; reaching it switches the model off
  monthlyBudgetRs?: number; // model spend per month; reaching it switches the model off
  spendByDay?: Record<string, number>; // demo-clock date -> model spend in rupees
  alerts?: SpendAlert[];
  guestDailyCap?: number; // typed guest messages per device per day, across chats
  sponsoredOn?: boolean; // master switch for the sponsored slot
  parserModel?: "simulated" | "real"; // which model reads messages the rules cannot; "real" calls /api/parse
  syntheticCatalogue?: boolean; // append ~200 generated test products (lib/synthetic.ts) to the hand-made catalogue
}
export interface SpendAlert {
  at: string; // demo-clock date
  scope: "day" | "month";
  pct: 50 | 80 | 100;
  spentRs: number;
  capRs: number;
}
export interface ChatSession {
  id: string; // random per chat, no link to the person
  startedAt: string;
  turns: number;
}
export interface SaleReport {
  date: string;
  brandId: string;
  productId: string;
  orderRef: string;
  amountRs: number;
}
export const DEFAULT_LIMITS = { specific: 3, vague: 6 };
export const resultLimit = (ops: Pick<Ops, "limitSpecific" | "limitVague">, specific: boolean) =>
  Math.max(1, Math.round((specific ? ops.limitSpecific ?? DEFAULT_LIMITS.specific : ops.limitVague ?? DEFAULT_LIMITS.vague) || 1));

export interface Data {
  v: number;
  baseDate: string;
  brands: Brand[];
  products: Product[];
  evidence: Evidence[];
  profiles: Record<string, Profile>;
  reasons: ReasonLine[];
  routes: Record<string, Route>;
  diffs: Diff[];
  statusLog: StatusLog[];
  events: RedirectEvent[];
  chatSessions?: ChatSession[]; // counts only, no text
  sales?: SaleReport[]; // reported by brands, imported by CSV
  impressions?: Record<string, number>; // productId -> times shown on a chat card. Product ids only, no slots, no text.
  scrapeRuns: ScrapeRun[];
  user: User | null;
  saved: string[];
  history: HistoryEntry[];
  children: ChildProfile[]; // several profiles, one consent record covers them
  consents: Consent[];
  deletionRequests: { at: string; note: string }[];
  ops: Ops;
}

export const bandOf = (months: number): Band => {
  for (const b of BANDS) if (months <= BAND_MONTHS[b][1]) return b;
  return "13+";
};
export const bandLabel = (b: Band) => (b === "13+" ? "13–14 years" : `${b.replace("-", "–")} years`);
export const ageText = (min: number, max: number) => {
  const f = (m: number) => (m < 24 ? `${m} mo` : `${Math.round((m / 12) * 10) / 10} yr`);
  return `${f(min)} – ${f(max)}`;
};
export const inr = (n: number) => `₹${n.toLocaleString("en-IN")}`;

// Shown when a product points at a brand that is not on file (the gate's "Name and brand set" check fails).
export const NO_BRAND: Brand = { id: "", name: "(no brand on file)", url: "", platform: "custom", authorisation: null, terms: "" };
export const brandOf = (d: Pick<Data, "brands">, brandId: string): Brand => d.brands.find((b) => b.id === brandId) ?? NO_BRAND;
