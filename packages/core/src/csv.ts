// CSV helpers and the catalogue and sales import validators (plan section 8).
// Export prefixes a cell with ' when it starts with = + - @, a tab or a carriage return, so a spreadsheet never
// treats it as a formula (CSV injection guard, finding F13); import removes exactly that one prefix again.

import type { Data, SaleReport } from "./types";

const FORMULA_START = /^[=+\-@\t\r]/;

/** Undoes the export guard: drops one leading ' only when a formula character follows it. */
export const unguardCell = (cell: string): string => (cell.startsWith("'") && FORMULA_START.test(cell.slice(1)) ? cell.slice(1) : cell);

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  const endRow = () => {
    row.push(cell);
    rows.push(row);
    row = [];
    cell = "";
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      // Inside quotes everything is data, including a carriage return (so a guarded "'\r..." cell round-trips).
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\r") {
      if (text[i + 1] === "\n") i++;
      endRow();
    } else if (c === "\n") endRow();
    else cell += c;
  }
  if (cell.length || row.length) endRow();
  return rows.filter((r) => r.some((x) => x.trim() !== ""));
}

export function toCsv(rows: (string | number)[][]): string {
  const esc = (v: string | number) => {
    let s = String(v);
    if (FORMULA_START.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(esc).join(",")).join("\n");
}

export const SALES_HEADER = ["date", "brand_id", "product_id", "order_ref", "amount_inr"];
/** Parse a brand's sales report. Every bad row is rejected with its line number; good rows are returned. */
export function parseSalesCsv(text: string, d: Data): { rows: SaleReport[]; errors: { line: number; msg: string }[] } {
  const grid = parseCsv(text).filter((r) => r.some((c) => c.trim()));
  const rows: SaleReport[] = [];
  const errors: { line: number; msg: string }[] = [];
  if (!grid.length) return { rows, errors: [{ line: 1, msg: "empty file" }] };
  const head = grid[0].map((h) => h.trim().toLowerCase());
  if (SALES_HEADER.some((h, i) => head[i] !== h)) return { rows, errors: [{ line: 1, msg: `header must be: ${SALES_HEADER.join(",")}` }] };
  const seen = new Set((d.sales ?? []).map((s) => `${s.brandId}|${s.orderRef}`));
  grid.slice(1).forEach((r, i) => {
    const line = i + 2;
    const [date, brandId, productId, orderRef, amount] = r.map((c) => (c ?? "").trim());
    const p = d.products.find((x) => x.id === productId);
    const amt = Number(amount.replace(/,/g, ""));
    let msg = "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) msg = `bad date "${date}" (use YYYY-MM-DD)`;
    else if (!d.brands.some((b) => b.id === brandId)) msg = `unknown brand "${brandId}"`;
    else if (!p) msg = `unknown product "${productId}"`;
    else if (p.brandId !== brandId) msg = `product "${productId}" does not belong to brand "${brandId}"`;
    else if (!orderRef) msg = "missing order ref";
    else if (!(amt > 0)) msg = `amount must be more than 0 (got "${amount}")`;
    else if (seen.has(`${brandId}|${orderRef}`)) msg = `duplicate order ref "${orderRef}"`;
    if (msg) return void errors.push({ line, msg });
    seen.add(`${brandId}|${orderRef}`);
    rows.push({ date, brandId, productId, orderRef, amountRs: amt });
  });
  return { rows, errors };
}

// ---------------------------------------------------------------------------------------------------------------
// Catalogue import (plan 8.1-8.3). Pure: the caller supplies the vocabulary, brands and existing products.

export const PRODUCT_HEADER = [
  "id", "brand", "source_url", "name", "price_inr", "price_as_of", "category", "age_min_months", "age_max_months",
  "interests", "occasions", "material", "pieces", "availability_note", "short_description", "giftable", "curator_boost",
] as const;
/** Export adds the read-only stage; import accepts and ignores it, so an export can be edited and re-imported. */
export const PRODUCT_EXPORT_HEADER = [...PRODUCT_HEADER, "status"] as const;
/**
 * M1's forms, without `occasions` (plan 3.3). A file in one of them still imports and leaves every product's
 * occasions as they are. These forms are retired after the M2 staging acceptance, with notice to the curators.
 */
export const LEGACY_PRODUCT_HEADER = PRODUCT_HEADER.filter((h) => h !== "occasions");
export const LEGACY_PRODUCT_EXPORT_HEADER = [...LEGACY_PRODUCT_HEADER, "status"];
const PRODUCT_HEADERS: readonly (readonly string[])[] = [PRODUCT_HEADER, PRODUCT_EXPORT_HEADER, LEGACY_PRODUCT_HEADER, LEGACY_PRODUCT_EXPORT_HEADER];
export const CSV_MAX_ROWS = 500;
export const CSV_MAX_BYTES = 2 * 1024 * 1024;
/** 180 months (15 years): the open top end the catalogue already uses ("ages 6+" is 72-180); above every band. */
const MAX_AGE_MONTHS = 180;
const MAX_INTERESTS = 10;
/** The curation rule (curation guide): more than this is a warning, not an error, so the import still runs. */
export const CURATION_MAX_INTERESTS = 3;
const MAX_PAISE = 2_147_483_647;

export type CsvErrorCode =
  | "bad_header" | "file_too_large" | "too_many_rows" | "wrong_column_count" | "missing_value"
  | "unknown_id" | "unknown_brand" | "ambiguous_brand" | "bad_url" | "host_mismatch" | "duplicate_url" | "bad_price"
  | "bad_date" | "unknown_category" | "unknown_interest" | "bad_interests" | "unknown_occasion" | "bad_occasions"
  | "bad_age" | "too_long" | "bad_boolean" | "bad_boost"
  | "unknown_product" | "product_brand_mismatch" | "bad_amount" | "duplicate_order_ref";

/** Fixed text per code: an error never repeats a cell's value, so a report holds no more than the file itself. */
export const CSV_ERROR_MESSAGES: Record<CsvErrorCode, string> = {
  bad_header: "the header row must be exactly the documented columns, in order",
  file_too_large: `the file is larger than ${CSV_MAX_BYTES / 1024 / 1024} MB`,
  too_many_rows: `the file has more than ${CSV_MAX_ROWS} rows`,
  wrong_column_count: "the row does not have the same number of cells as the header",
  missing_value: "a value is required",
  unknown_id: "no product has this id",
  unknown_brand: "no brand has this id or name",
  ambiguous_brand: "more than one brand has this name: use the brand id",
  bad_url: "must be an http:// or https:// address",
  host_mismatch: "the address is not on the brand's site",
  duplicate_url: "another product already has this address",
  bad_price: "must be a number above 0 with at most 2 decimals",
  bad_date: "must be a date as YYYY-MM-DD, not in the future",
  unknown_category: "not a category slug",
  unknown_interest: "not an interest slug",
  bad_interests: `at most ${MAX_INTERESTS} interests, each once`,
  unknown_occasion: "not an occasion slug",
  bad_occasions: "each occasion at most once",
  bad_age: `whole months, 0 <= min < max <= ${MAX_AGE_MONTHS}, or both blank`,
  too_long: "longer than allowed",
  bad_boolean: "must be true, false or blank",
  bad_boost: "must be a whole number from 0 to 10",
  unknown_product: "no product has this id or source URL",
  product_brand_mismatch: "the product does not belong to this brand",
  bad_amount: "must be a number above 0 with at most 2 decimals",
  duplicate_order_ref: "this brand already reported this order",
};

export type CsvError = { line: number; column: string; code: CsvErrorCode; message: string };
const err = (line: number, column: string, code: CsvErrorCode): CsvError => ({ line, column, code, message: CSV_ERROR_MESSAGES[code] });

/** A warning is reported with the result but does not stop the import (plan 3.5). Fixed text, like errors. */
export type CsvWarningCode = "many_interests";
export const CSV_WARNING_MESSAGES: Record<CsvWarningCode, string> = {
  many_interests: `more than ${CURATION_MAX_INTERESTS} interests: the curation guide allows at most ${CURATION_MAX_INTERESTS}`,
};
export type CsvWarning = { line: number; column: string; code: CsvWarningCode; message: string };
const warn = (line: number, column: string, code: CsvWarningCode): CsvWarning => ({ line, column, code, message: CSV_WARNING_MESSAGES[code] });

export type CsvBrand = { id: string; name: string; url: string };
export type ProductCsvContext = {
  categories: ReadonlySet<string>;
  interests: ReadonlySet<string>;
  occasions: ReadonlySet<string>;
  brands: readonly CsvBrand[];
  /** Existing products: id -> source_url. */
  products: ReadonlyMap<string, string>;
  /** Today in IST, YYYY-MM-DD. */
  today: string;
};
export type ProductRow = {
  line: number;
  id: string | null;
  brandId: string;
  sourceUrl: string;
  name: string;
  pricePaise: number;
  priceAsOf: string;
  category: string | null;
  ageMinMonths: number | null;
  ageMaxMonths: number | null;
  interests: string[];
  /** null: the file has no occasions column (a legacy form), so the product's occasions are left as they are. */
  occasions: string[] | null;
  material: string;
  pieces: string;
  availabilityNote: string;
  shortDescription: string;
  giftable: boolean;
  curatorBoost: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Rupees with at most 2 decimals to paise, without floating point. null when invalid or not above 0. */
export const rupeesToPaise = (s: string): number | null => {
  const m = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(s.replace(/,/g, ""));
  if (!m) return null;
  const paise = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return paise > 0 && paise <= MAX_PAISE ? paise : null;
};
/** Paise back to the shortest rupee text ("499", "499.5", "499.05"). */
export const paiseToRupees = (paise: number): string => {
  const whole = Math.floor(paise / 100);
  const frac = String(paise % 100).padStart(2, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : String(whole);
};

const isDate = (s: string, today: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s && s <= today;
};
const hostOf = (url: string): string | null => {
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
};
const onBrandSite = (host: string, brandUrl: string) => {
  const brandHost = (hostOf(brandUrl) ?? "").replace(/^www\./, "");
  return brandHost !== "" && (host === brandHost || host.endsWith(`.${brandHost}`));
};
const wholeNumber = (s: string) => (/^\d{1,4}$/.test(s) ? Number(s) : null);

/**
 * Splits the file into header and data rows, with the file-level checks (size, row count, header). The header must be
 * exactly one of `accepted`; `head` is the one it matched, so columns are found by name.
 */
const gridOf = (text: string, accepted: readonly (readonly string[])[]) => {
  if (new TextEncoder().encode(text).length > CSV_MAX_BYTES) return { errors: [err(1, "", "file_too_large")], rows: [], head: [] };
  const grid = parseCsv(text.replace(/^\uFEFF/, ""));
  const head = (grid[0] ?? []).map((h) => h.trim().toLowerCase());
  const same = (want: readonly string[]) => head.length === want.length && want.every((h, i) => head[i] === h);
  if (!accepted.some(same)) return { errors: [err(1, "", "bad_header")], rows: [], head };
  if (grid.length - 1 > CSV_MAX_ROWS) return { errors: [err(1, "", "too_many_rows")], rows: [], head };
  return { errors: [] as CsvError[], rows: grid.slice(1), head, width: head.length };
};

/**
 * Validates a catalogue CSV. Every row is checked and every error reported; the caller writes nothing unless
 * `errors` is empty (plan 8.2). Warnings never stop an import. Line numbers count the header as line 1. The status
 * column, if present, is ignored.
 */
export const validateProductRows = (
  text: string,
  ctx: ProductCsvContext,
): { valid: ProductRow[]; errors: CsvError[]; warnings: CsvWarning[] } => {
  const file = gridOf(text, PRODUCT_HEADERS);
  if (file.errors.length) return { valid: [], errors: file.errors, warnings: [] };
  const hasOccasions = file.head.includes("occasions");
  const errors: CsvError[] = [];
  const warnings: CsvWarning[] = [];
  const valid: ProductRow[] = [];
  const urlOwner = new Map([...ctx.products].map(([id, url]) => [url, id]));
  const seenUrls = new Map<string, number>();

  file.rows.forEach((raw, i) => {
    const line = i + 2;
    if (raw.length !== file.width) return void errors.push(err(line, "", "wrong_column_count"));
    // Spaces around a value are dropped; tabs and line breaks are data (so an export re-imports unchanged).
    const cell = (col: (typeof PRODUCT_HEADER)[number]) => unguardCell(raw[file.head.indexOf(col)] ?? "").replace(/^ +| +$/g, "");
    const before = errors.length;
    const bad = (column: string, code: CsvErrorCode) => void errors.push(err(line, column, code));
    const long = (col: (typeof PRODUCT_HEADER)[number], max: number) => {
      const v = cell(col);
      if (v.length > max) bad(col, "too_long");
      return v;
    };

    const idText = cell("id");
    const id = idText === "" ? null : idText.toLowerCase();
    if (id !== null && (!UUID.test(id) || !ctx.products.has(id))) bad("id", "unknown_id");

    const brandText = cell("brand");
    const byId = ctx.brands.find((b) => b.id === brandText.toLowerCase());
    const byName = byId ? [] : ctx.brands.filter((b) => b.name.trim().toLowerCase() === brandText.toLowerCase());
    const brand = byId ?? (byName.length === 1 ? byName[0] : undefined);
    if (brandText === "") bad("brand", "missing_value");
    else if (!brand) bad("brand", byName.length > 1 ? "ambiguous_brand" : "unknown_brand");

    const sourceUrl = cell("source_url");
    const host = hostOf(sourceUrl);
    if (!host) bad("source_url", "bad_url");
    else if (brand && !onBrandSite(host, brand.url)) bad("source_url", "host_mismatch");
    else {
      const owner = urlOwner.get(sourceUrl);
      if (seenUrls.has(sourceUrl) || (owner !== undefined && owner !== id)) bad("source_url", "duplicate_url");
      seenUrls.set(sourceUrl, line);
    }

    const name = cell("name");
    if (name === "") bad("name", "missing_value");
    else if (name.length > 200) bad("name", "too_long");

    const pricePaise = rupeesToPaise(cell("price_inr"));
    if (pricePaise === null) bad("price_inr", "bad_price");
    const priceAsOf = cell("price_as_of");
    if (!isDate(priceAsOf, ctx.today)) bad("price_as_of", "bad_date");

    const category = cell("category") || null;
    if (category !== null && !ctx.categories.has(category)) bad("category", "unknown_category");

    const minText = cell("age_min_months");
    const maxText = cell("age_max_months");
    const ageMin = wholeNumber(minText);
    const ageMax = wholeNumber(maxText);
    const bothBlank = minText === "" && maxText === "";
    if (!bothBlank && (ageMin === null || ageMax === null || !(ageMin < ageMax) || ageMax > MAX_AGE_MONTHS)) {
      bad("age_min_months", "bad_age");
    }

    const interestText = cell("interests");
    const interests = interestText === "" ? [] : interestText.split("|").map((x) => x.trim());
    if (interests.some((x) => !ctx.interests.has(x))) bad("interests", "unknown_interest");
    else if (interests.length > MAX_INTERESTS || new Set(interests).size !== interests.length) bad("interests", "bad_interests");
    else if (interests.length > CURATION_MAX_INTERESTS) warnings.push(warn(line, "interests", "many_interests"));

    const occasionText = hasOccasions ? cell("occasions") : "";
    const occasions = !hasOccasions ? null : occasionText === "" ? [] : occasionText.split("|").map((x) => x.trim());
    if (occasions?.some((x) => !ctx.occasions.has(x))) bad("occasions", "unknown_occasion");
    else if (occasions && new Set(occasions).size !== occasions.length) bad("occasions", "bad_occasions");

    const material = long("material", 200);
    const pieces = long("pieces", 200);
    const availabilityNote = long("availability_note", 200);
    const shortDescription = long("short_description", 1_000);

    const giftText = cell("giftable").toLowerCase();
    if (!["", "true", "false"].includes(giftText)) bad("giftable", "bad_boolean");
    const boostText = cell("curator_boost");
    const boost = boostText === "" ? 0 : wholeNumber(boostText);
    if (boost === null || boost > 10) bad("curator_boost", "bad_boost");

    if (errors.length > before || !brand || pricePaise === null) return;
    valid.push({
      line, id, brandId: brand.id, sourceUrl, name, pricePaise, priceAsOf, category,
      ageMinMonths: bothBlank ? null : ageMin, ageMaxMonths: bothBlank ? null : ageMax,
      interests, occasions, material, pieces, availabilityNote, shortDescription,
      giftable: giftText === "true", curatorBoost: boost ?? 0,
    });
  });
  return { valid: errors.length ? [] : valid, errors, warnings };
};

export type ProductExportRow = Omit<ProductRow, "line" | "id" | "occasions"> & { id: string; occasions: string[]; status: string };
/** The export file (header + rows, in the order given). Re-importing it unchanged changes nothing. */
export const productsToCsv = (rows: readonly ProductExportRow[]): string =>
  toCsv([
    [...PRODUCT_EXPORT_HEADER],
    ...rows.map((r) => [
      r.id, r.brandId, r.sourceUrl, r.name, paiseToRupees(r.pricePaise), r.priceAsOf, r.category ?? "",
      r.ageMinMonths ?? "", r.ageMaxMonths ?? "", [...r.interests].sort().join("|"), [...r.occasions].sort().join("|"), r.material, r.pieces,
      r.availabilityNote, r.shortDescription, r.giftable ? "true" : "false", r.curatorBoost, r.status,
    ]),
  ]) + "\n";

// ---------------------------------------------------------------------------------------------------------------
// Brand sales report import (plan 8.5).

export type SalesCsvContext = {
  brandIds: ReadonlySet<string>;
  /** product id -> brand id */
  productBrand: ReadonlyMap<string, string>;
  /** product source_url -> product id (decision Q5: brands may name a product by its page URL). */
  productByUrl: ReadonlyMap<string, string>;
  /** `${brandId}|${orderRef}` already in brand_sales_report. */
  existingOrders: ReadonlySet<string>;
  today: string;
};
export type SalesRow = { line: number; soldOn: string; brandId: string; productId: string; orderRef: string; amountPaise: number };

export const validateSalesRows = (text: string, ctx: SalesCsvContext): { valid: SalesRow[]; errors: CsvError[] } => {
  const file = gridOf(text, [SALES_HEADER]);
  if (file.errors.length) return { valid: [], errors: file.errors };
  const errors: CsvError[] = [];
  const valid: SalesRow[] = [];
  const seen = new Set(ctx.existingOrders);
  file.rows.forEach((raw, i) => {
    const line = i + 2;
    if (raw.length !== file.width) return void errors.push(err(line, "", "wrong_column_count"));
    const [soldOn, brandText, productText, orderRef, amount] = raw.map((c) => unguardCell(c).trim());
    const brandId = (brandText ?? "").toLowerCase();
    // Decision Q5: the product_id column holds our product id or the product's source_url, matched exactly.
    const productRef = productText ?? "";
    const productId = UUID.test(productRef) ? productRef.toLowerCase() : ctx.productByUrl.get(productRef) ?? productRef;
    const before = errors.length;
    const bad = (column: string, code: CsvErrorCode) => void errors.push(err(line, column, code));
    if (!isDate(soldOn ?? "", ctx.today)) bad("date", "bad_date");
    const brandOk = ctx.brandIds.has(brandId);
    if (!brandOk) bad("brand_id", "unknown_brand");
    const owner = ctx.productBrand.get(productId);
    if (owner === undefined) bad("product_id", "unknown_product");
    else if (brandOk && owner !== brandId) bad("product_id", "product_brand_mismatch");
    if (!orderRef) bad("order_ref", "missing_value");
    else if (orderRef.length > 100) bad("order_ref", "too_long");
    else if (seen.has(`${brandId}|${orderRef}`)) bad("order_ref", "duplicate_order_ref");
    const amountPaise = rupeesToPaise(amount ?? "");
    if (amountPaise === null) bad("amount_inr", "bad_amount");
    if (orderRef) seen.add(`${brandId}|${orderRef}`);
    if (errors.length > before || amountPaise === null || !soldOn || !orderRef) return;
    valid.push({ line, soldOn, brandId, productId, orderRef, amountPaise });
  });
  return { valid: errors.length ? [] : valid, errors };
};
