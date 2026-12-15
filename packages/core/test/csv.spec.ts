// csv.ts: the catalogue and sales validators (plan 8.1-8.5) and the formula guard (8.4, finding F13).

import { describe, expect, it } from "vitest";
import {
  CSV_MAX_ROWS,
  CSV_WARNING_MESSAGES,
  LEGACY_PRODUCT_EXPORT_HEADER,
  LEGACY_PRODUCT_HEADER,
  paiseToRupees,
  parseCsv,
  PRODUCT_EXPORT_HEADER,
  PRODUCT_HEADER,
  productsToCsv,
  rupeesToPaise,
  SALES_HEADER,
  toCsv,
  unguardCell,
  validateProductRows,
  validateSalesRows,
  type ProductCsvContext,
} from "../src/csv";

const BRAND = "11111111-1111-4111-8111-111111111111";
const BRAND2 = "22222222-2222-4222-8222-222222222222";
const BRAND3 = "33333333-3333-4333-8333-333333333333";
const EXISTING = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ctx: ProductCsvContext = {
  categories: new Set(["building", "books"]),
  interests: new Set(["dinosaurs", "space", "art", "music"]),
  occasions: new Set(["birthday", "festival", "return_gift"]),
  brands: [
    { id: BRAND, name: "Oak & Pine", url: "https://www.oakpine.in" },
    { id: BRAND2, name: "Twin", url: "https://twin-a.in" },
    { id: BRAND3, name: "twin", url: "https://twin-b.in" },
  ],
  products: new Map([
    [EXISTING, "https://oakpine.in/p/stacker"],
    [OTHER, "https://oakpine.in/p/other"],
  ]),
  today: "2026-12-01",
};
const good: Record<(typeof PRODUCT_HEADER)[number], string> = {
  id: "",
  brand: "Oak & Pine",
  source_url: "https://shop.oakpine.in/p/new-thing",
  name: "Wooden rainbow stacker",
  price_inr: "1,499.5",
  price_as_of: "2026-11-30",
  category: "building",
  age_min_months: "12",
  age_max_months: "36",
  interests: "art|space",
  occasions: "birthday",
  material: "Neem wood",
  pieces: "7",
  availability_note: "",
  short_description: "- great for travel",
  giftable: "TRUE",
  curator_boost: "",
};
const file = (...rows: Partial<typeof good>[]) => toCsv([[...PRODUCT_HEADER], ...rows.map((r) => PRODUCT_HEADER.map((h) => ({ ...good, ...r })[h]))]);
const codes = (...rows: Partial<typeof good>[]) => validateProductRows(file(...rows), ctx).errors.map((e) => `${e.line}:${e.column}:${e.code}`);

describe("validateProductRows", () => {
  it("accepts a good row, converting price to paise and the guarded cell back", () => {
    const { valid, errors } = validateProductRows(file({}), ctx);
    expect(errors).toEqual([]);
    expect(valid).toEqual([
      {
        line: 2, id: null, brandId: BRAND, sourceUrl: good.source_url, name: good.name, pricePaise: 149_950,
        priceAsOf: "2026-11-30", category: "building", ageMinMonths: 12, ageMaxMonths: 36, interests: ["art", "space"],
        occasions: ["birthday"], material: "Neem wood", pieces: "7", availabilityNote: "", shortDescription: "- great for travel", giftable: true, curatorBoost: 0,
      },
    ]);
  });

  it.each([
    [{ id: "not-a-uuid" }, "2:id:unknown_id"],
    [{ id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" }, "2:id:unknown_id"],
    [{ brand: "Nobody" }, "2:brand:unknown_brand"],
    [{ brand: "TWIN", source_url: "https://twin-a.in/x" }, "2:brand:ambiguous_brand"],
    [{ brand: "" }, "2:brand:missing_value"],
    [{ source_url: "ftp://oakpine.in/x" }, "2:source_url:bad_url"],
    [{ source_url: "javascript:alert(1)" }, "2:source_url:bad_url"],
    [{ source_url: "https://oakpine.in.evil.example/x" }, "2:source_url:host_mismatch"],
    [{ source_url: "https://notoakpine.in/x" }, "2:source_url:host_mismatch"],
    [{ source_url: "https://oakpine.in/p/other" }, "2:source_url:duplicate_url"],
    [{ name: "" }, "2:name:missing_value"],
    [{ name: "x".repeat(201) }, "2:name:too_long"],
    [{ price_inr: "0" }, "2:price_inr:bad_price"],
    [{ price_inr: "12.345" }, "2:price_inr:bad_price"],
    [{ price_inr: "-5" }, "2:price_inr:bad_price"],
    [{ price_as_of: "2026-12-02" }, "2:price_as_of:bad_date"],
    [{ price_as_of: "2026-02-30" }, "2:price_as_of:bad_date"],
    [{ category: "rockets" }, "2:category:unknown_category"],
    [{ age_min_months: "36", age_max_months: "12" }, "2:age_min_months:bad_age"],
    [{ age_min_months: "12", age_max_months: "" }, "2:age_min_months:bad_age"],
    [{ age_min_months: "0", age_max_months: "181" }, "2:age_min_months:bad_age"],
    [{ age_min_months: "1.5", age_max_months: "12" }, "2:age_min_months:bad_age"],
    [{ interests: "art|unicorns" }, "2:interests:unknown_interest"],
    [{ interests: "art|art" }, "2:interests:bad_interests"],
    [{ material: "m".repeat(201) }, "2:material:too_long"],
    [{ short_description: "d".repeat(1001) }, "2:short_description:too_long"],
    [{ giftable: "yes" }, "2:giftable:bad_boolean"],
    [{ curator_boost: "11" }, "2:curator_boost:bad_boost"],
    [{ curator_boost: "-1" }, "2:curator_boost:bad_boost"],
  ])("rejects %j with %s", (row, code) => {
    expect(codes(row)).toEqual([code]);
  });

  it("lets a row keep its own address, but not take another product's or repeat one in the file", () => {
    expect(codes({ id: EXISTING, source_url: "https://oakpine.in/p/stacker" })).toEqual([]);
    expect(codes({ id: EXISTING, source_url: "https://oakpine.in/p/other" })).toEqual(["2:source_url:duplicate_url"]);
    expect(codes({}, {})).toEqual(["3:source_url:duplicate_url"]);
  });

  it("reports every error in the file and returns no rows if there is any", () => {
    const r = validateProductRows(file({}, { brand: "Nobody", price_inr: "x", source_url: "https://shop.oakpine.in/p/2" }, { source_url: "https://shop.oakpine.in/p/3", giftable: "?" }), ctx);
    expect(r.valid).toEqual([]);
    expect(r.errors.map((e) => `${e.line}:${e.code}`)).toEqual(["3:unknown_brand", "3:bad_price", "4:bad_boolean"]);
  });

  it("never repeats a cell's value in an error", () => {
    const canary = "ZQX-canary-7731";
    const r = validateProductRows(file({ brand: canary, source_url: canary, category: canary, interests: canary, occasions: canary, giftable: canary }), ctx);
    expect(r.errors.length).toBeGreaterThan(3);
    expect(JSON.stringify(r.errors)).not.toContain("ZQX");
  });

  it("rejects a wrong header, a short row, and files over the row or size limit as a whole", () => {
    expect(validateProductRows("id,name\n,x", ctx).errors.map((e) => e.code)).toEqual(["bad_header"]);
    expect(validateProductRows(`${PRODUCT_HEADER.join(",")}\n,Oak & Pine`, ctx).errors.map((e) => e.code)).toEqual(["wrong_column_count"]);
    const many = Array.from({ length: CSV_MAX_ROWS + 1 }, (_, i) => ({ source_url: `https://oakpine.in/p/n${i}` }));
    expect(validateProductRows(file(...many), ctx).errors.map((e) => e.code)).toEqual(["too_many_rows"]);
    expect(validateProductRows(file(...many.slice(0, CSV_MAX_ROWS)), ctx).errors).toEqual([]);
    expect(validateProductRows(file({ short_description: "x".repeat(3 * 1024 * 1024) }), ctx).errors.map((e) => e.code)).toEqual(["file_too_large"]);
  });

  it("accepts the export header and ignores its status column", () => {
    const text = toCsv([[...PRODUCT_EXPORT_HEADER], [...PRODUCT_HEADER.map((h) => good[h]), "published"]]);
    expect(validateProductRows(text, ctx).errors).toEqual([]);
  });
});

describe("occasions column and header forms (M2-T02, plan 3.3)", () => {
  /** M1's export header, written out in full so a change to the legacy constants cannot pass unnoticed. */
  const M1_EXPORT_HEADER =
    "id,brand,source_url,name,price_inr,price_as_of,category,age_min_months,age_max_months,interests,material,pieces,availability_note,short_description,giftable,curator_boost,status";
  const legacyRow = LEGACY_PRODUCT_HEADER.map((h) => good[h as keyof typeof good]);

  it("reads occasions from the new header; blank means none", () => {
    expect(validateProductRows(file({ occasions: "festival|birthday" }), ctx).valid[0]?.occasions).toEqual(["festival", "birthday"]);
    expect(validateProductRows(file({ occasions: " birthday | return_gift " }), ctx).valid[0]?.occasions).toEqual(["birthday", "return_gift"]);
    expect(validateProductRows(file({ occasions: "" }), ctx).valid[0]?.occasions).toEqual([]);
  });

  it("refuses an unknown or repeated occasion, naming the column but never the value", () => {
    expect(codes({ occasions: "wedding" })).toEqual(["2:occasions:unknown_occasion"]);
    expect(codes({ occasions: "birthday|birthday" })).toEqual(["2:occasions:bad_occasions"]);
    expect(JSON.stringify(validateProductRows(file({ occasions: "wedding" }), ctx).errors)).not.toContain("wedding");
  });

  it("still imports M1's import header: occasions null (left as they are), every other column read by name", () => {
    const r = validateProductRows(toCsv([[...LEGACY_PRODUCT_HEADER], legacyRow]), ctx);
    expect(r.errors).toEqual([]);
    expect(r.valid[0]).toMatchObject({ occasions: null, interests: ["art", "space"], material: "Neem wood", pieces: "7", giftable: true });
  });

  it("still imports an M1 export file (with status)", () => {
    expect(LEGACY_PRODUCT_EXPORT_HEADER.join(",")).toBe(M1_EXPORT_HEADER);
    const r = validateProductRows(`${M1_EXPORT_HEADER}\n${toCsv([[...legacyRow, "published"]])}`, ctx);
    expect(r.errors).toEqual([]);
    expect(r.valid[0]).toMatchObject({ occasions: null, material: "Neem wood", curatorBoost: 0 });
  });

  it("accepts exactly four header forms; any other order or set of columns is bad_header", () => {
    const withRow = (header: readonly string[]) =>
      validateProductRows(toCsv([[...header], header.map((h) => (h === "status" ? "published" : good[h as keyof typeof good]))]), ctx).errors;
    for (const header of [PRODUCT_HEADER, PRODUCT_EXPORT_HEADER, LEGACY_PRODUCT_HEADER, LEGACY_PRODUCT_EXPORT_HEADER]) expect(withRow(header)).toEqual([]);
    const moved = [...LEGACY_PRODUCT_HEADER, "occasions"];
    expect(withRow(moved).map((e) => e.code)).toEqual(["bad_header"]);
    expect(withRow(PRODUCT_HEADER.filter((h) => h !== "material")).map((e) => e.code)).toEqual(["bad_header"]);
  });

  it("exports the new header, occasions sorted", () => {
    const row = { ...validateProductRows(file({ occasions: "return_gift|birthday" }), ctx).valid[0], id: EXISTING, status: "draft" };
    const text = productsToCsv([{ ...row, occasions: row.occasions ?? [], brandId: BRAND, sourceUrl: "https://oakpine.in/p/stacker" }]);
    const [head, cells] = parseCsv(text);
    expect(head).toEqual([...PRODUCT_EXPORT_HEADER]);
    expect(cells?.[PRODUCT_EXPORT_HEADER.indexOf("occasions")]).toBe("birthday|return_gift");
  });
});

describe("more than 3 interests is a warning (plan 3.5, finding M2F8)", () => {
  it("warns on 4 interests, with the line, and still accepts the row", () => {
    const r = validateProductRows(file({}, { source_url: "https://oakpine.in/p/four", interests: "art|space|music|dinosaurs" }), ctx);
    expect(r.errors).toEqual([]);
    expect(r.valid).toHaveLength(2);
    expect(r.warnings).toEqual([{ line: 3, column: "interests", code: "many_interests", message: CSV_WARNING_MESSAGES.many_interests }]);
    expect(JSON.stringify(r.warnings)).not.toContain("dinosaurs");
  });

  it("does not warn on 3 or fewer", () => {
    expect(validateProductRows(file({ interests: "art|space|music" }), ctx).warnings).toEqual([]);
  });

  it("keeps more than 10 (or a repeat) an error, without a warning on top", () => {
    const r = validateProductRows(file({ interests: "art|art|space|music" }), ctx);
    expect(r.errors.map((e) => e.code)).toEqual(["bad_interests"]);
    expect(r.warnings).toEqual([]);
  });
});

describe("formula guard and round trip", () => {
  it.each(["=", "+", "-", "@", "\t", "\r"])("prefixes a cell starting with %j on export and removes it on import", (c) => {
    const value = `${c}SUM(A1)`;
    const out = toCsv([[value]]);
    expect(out.replace(/^"/, "").startsWith(`'${c}`)).toBe(true);
    expect(unguardCell(`'${c}SUM(A1)`)).toBe(value);
  });

  it("keeps an apostrophe the curator typed", () => {
    expect(unguardCell("'tis the season")).toBe("'tis the season");
  });

  it("exports rows that validate back to the same rows", () => {
    const row = { ...validateProductRows(file({}), ctx).valid[0], id: EXISTING, sourceUrl: "https://oakpine.in/p/stacker", status: "published" };
    const text = productsToCsv([{ ...row, occasions: row.occasions ?? [], brandId: BRAND }]);
    const again = validateProductRows(text, ctx);
    expect(again.errors).toEqual([]);
    const { line: _line, ...back } = again.valid[0] ?? { line: 0 };
    const { status: _status, line: _l, ...sent } = row;
    expect(back).toEqual(sent);
    expect(parseCsv(text)[1]?.[4]).toBe("1499.5");
  });

  it("converts rupees and paise exactly", () => {
    expect(rupeesToPaise("0.1")).toBe(10);
    expect(rupeesToPaise("19.99")).toBe(1999);
    expect(rupeesToPaise("1e3")).toBeNull();
    expect(paiseToRupees(1999)).toBe("19.99");
    expect(paiseToRupees(1950)).toBe("19.5");
    expect(paiseToRupees(1905)).toBe("19.05");
    expect(paiseToRupees(1900)).toBe("19");
  });
});

describe("validateSalesRows", () => {
  const P1 = EXISTING;
  const P1_URL = "https://shop.example.com/products/stacker?ref=1";
  const sctx = {
    brandIds: new Set([BRAND, BRAND2]),
    productBrand: new Map([[P1, BRAND]]),
    productByUrl: new Map([[P1_URL, P1]]),
    existingOrders: new Set([`${BRAND}|OLD-1`]),
    today: "2026-12-01",
  };
  const sales = (...rows: string[][]) => validateSalesRows(toCsv([SALES_HEADER, ...rows]), sctx);
  const row = (over: Partial<Record<"date" | "brand" | "product" | "ref" | "amount", string>> = {}) => [
    over.date ?? "2026-11-30", over.brand ?? BRAND, over.product ?? P1, over.ref ?? "ORD-1", over.amount ?? "1299",
  ];

  it("accepts a good row as paise", () => {
    expect(sales(row())).toEqual({ valid: [{ line: 2, soldOn: "2026-11-30", brandId: BRAND, productId: P1, orderRef: "ORD-1", amountPaise: 129_900 }], errors: [] });
  });

  it.each([
    [{ date: "30/11/2026" }, "date:bad_date"],
    [{ date: "2026-12-02" }, "date:bad_date"],
    [{ brand: OTHER }, "brand_id:unknown_brand"],
    [{ product: OTHER }, "product_id:unknown_product"],
    [{ brand: BRAND2 }, "product_id:product_brand_mismatch"],
    [{ ref: "" }, "order_ref:missing_value"],
    [{ ref: "OLD-1" }, "order_ref:duplicate_order_ref"],
    [{ amount: "0" }, "amount_inr:bad_amount"],
  ])("rejects %j with %s", (over, code) => {
    expect(sales(row(over)).errors.map((e) => `${e.column}:${e.code}`)).toEqual([code]);
  });

  it("rejects an order reported twice in one file", () => {
    expect(sales(row(), row()).errors.map((e) => `${e.line}:${e.code}`)).toEqual(["3:duplicate_order_ref"]);
  });
  // Decision Q5: product_id holds our id or the product's source_url.
  it("matches a product by its source_url and stores our id", () => {
    expect(sales(row({ product: P1_URL }))).toEqual({ valid: [{ line: 2, soldOn: "2026-11-30", brandId: BRAND, productId: P1, orderRef: "ORD-1", amountPaise: 129_900 }], errors: [] });
  });

  it("matches the id case-insensitively, but the URL exactly", () => {
    expect(sales(row({ product: P1.toUpperCase() })).errors).toEqual([]);
    expect(sales(row({ product: P1_URL.toUpperCase() })).errors.map((e) => `${e.line}:${e.column}:${e.code}`)).toEqual(["2:product_id:unknown_product"]);
    expect(sales(row({ product: `${P1_URL}/` })).errors.map((e) => e.code)).toEqual(["unknown_product"]);
  });

  it("takes ids and URLs in the same file", () => {
    const out = sales(row({ ref: "A" }), row({ product: P1_URL, ref: "B" }));
    expect(out.errors).toEqual([]);
    expect(out.valid.map((r) => `${r.line}:${r.productId}:${r.orderRef}`)).toEqual([`2:${P1}:A`, `3:${P1}:B`]);
  });

  it("reports an unknown product with its row number, and writes nothing", () => {
    const out = sales(row({ ref: "A" }), row({ product: "https://shop.example.com/products/missing", ref: "B" }), row({ ref: "C" }));
    expect(out.valid).toEqual([]);
    expect(out.errors.map((e) => `${e.line}:${e.column}:${e.code}`)).toEqual(["3:product_id:unknown_product"]);
    expect(out.errors[0]?.message).not.toContain("missing");
  });

  it("treats the same order named by id and by URL as a duplicate", () => {
    expect(sales(row({ ref: "X" }), row({ product: P1_URL, ref: "X" })).errors.map((e) => `${e.line}:${e.code}`)).toEqual(["3:duplicate_order_ref"]);
  });
});

describe("parseCsv line endings", () => {
  it("ends rows at LF, CRLF or CR outside quotes, and keeps a CR inside quotes", () => {
    expect(parseCsv('a,b\r\nc,d\re,f\ng,"h\ri"')).toEqual([["a", "b"], ["c", "d"], ["e", "f"], ["g", "h\ri"]]);
  });
});
