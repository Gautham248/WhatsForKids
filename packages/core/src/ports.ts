// The ports between core and storage. The backend implements them over Postgres (backend/src/readers); the demo
// builds the same shapes from its in-memory Data. Pure types: no runtime code.

import type { CatalogueSnapshot, EvidenceLine } from "./snapshot";
import type { ModelEvent } from "./chat";
import type { RouteKind, Slots } from "./types";

/** Loads the visible catalogue. Backend: product_visible_at($at) and friends. Demo: snapshotFromData(d, clock). */
export type CatalogueReader = {
  currentVersion: () => Promise<number>;
  snapshot: (at: Date) => Promise<CatalogueSnapshot>;
};

/** Everything a product page shows. Prices are rupees. Optional text fields are omitted when empty. */
export type ProductPage = {
  id: string;
  name: string;
  brandName: string;
  price: number;
  priceAsOf: string;
  photoUrl: string | null;
  ageMin: number;
  ageMax: number;
  category: string;
  material?: string;
  pieces?: string;
  cleaning?: string;
  availabilityNote?: string;
  shortDescription: string;
  personalisationNote?: string;
  profile: {
    intro: string;
    points: { title: string; body: string }[];
    playIdeas: { title: string; prompt: string }[];
    playSource: "product" | "type";
    whyPicked: string;
    sourceLabels: Record<string, string>;
  };
  /** Current evidence only. "No record, no line." */
  whatWeChecked: EvidenceLine[];
  route: { kind: RouteKind; disclosure: string };
};

/** Product page data, or null when the product is not visible at `at` (the API answers 404). */
export type ProductReader = {
  page: (id: string, at: Date) => Promise<ProductPage | null>;
};

// ---- backend-only ports (implemented over Postgres in backend/src/stores; the demo keeps its store) ----

/** Per-chat and per-device counters behind the caps (plan 6.4). Client-sent counts are never used. */
export type CapStore = {
  /** Loads the chat if it exists and belongs to this session; otherwise starts a new one with a server-issued id. */
  openChat: (sessionId: string, chatId: string | null) => Promise<{ chatId: string; typed: number; taps: number }>;
  countTurn: (chatId: string, kind: "typed" | "tap", taps: number) => Promise<void>;
  guestTypedToday: (deviceHash: string, day: string) => Promise<number>;
  countGuestTyped: (deviceHash: string, day: string) => Promise<void>;
};

export type SpendState = { dayPaise: number; monthPaise: number; dayCapPaise: number; monthCapPaise: number; disabled: boolean };
export type SpendAlertRaised = { scope: "day" | "month"; pct: 50 | 80 | 100 };

/** Model spend against the daily and monthly caps. */
export type SpendStore = {
  state: (day: string) => Promise<SpendState>;
  /** Adds usage atomically; returns the alerts this call raised (50/80/100%, once per period); 100% turns the model off. */
  add: (day: string, tokensIn: number, tokensOut: number, costPaise: number) => Promise<{ alerts: SpendAlertRaised[] }>;
};

/** What the backend records about use. Never text, never a child profile id. */
export type EventSink = {
  impressions: (day: string, productIds: readonly string[]) => Promise<void>;
  /** Returns the event id (the click parameter some routes carry, plan 6.7). */
  redirect: (e: {
    productId: string;
    routeId: string;
    position: number | null;
    sessionId: string | null;
    chatId: string | null;
    source: "chat" | "wishlist";
    sponsored: boolean;
    slots: Slots;
    /** When the click happened; the database's now() if omitted. */
    at?: Date;
  }) => Promise<string>;
  /** M3, signed-in parents only. */
  history: (userId: string, slots: Slots, productIds: readonly string[]) => Promise<void>;
};

/**
 * The model behind the parser. Only ever returns a ModelEvent (slots JSON or a failure), never text for a parent.
 * `Signal` is the platform's abort signal (the backend passes AbortSignal); core itself uses no platform types.
 */
export type SlotModel<Signal> = {
  parse: (message: string, slots: Slots, signal: Signal) => Promise<ModelEvent>;
};
