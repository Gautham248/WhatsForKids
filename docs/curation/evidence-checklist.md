# Evidence checklist

"No record, no line": the site shows a safety, material, age or developmental statement only when an approved,
unexpired document backs it, and a product whose page makes such a statement without one cannot be published. If a
document expires, the product stops showing to parents that day (India time) until a new one is approved.

The documents are uploaded and approved in the M2 admin screens. **Collect them now**, so each product is ready
when the screens arrive. Do not send real certificates to developers by chat or email; they go into the admin
screens only.

## Which documents a product needs

| Claim type | Needed when | Acceptable documents (examples) |
| --- | --- | --- |
| `age_suitability` | **Always**, for every product | The brand's age guidance: packaging photo, product specification sheet, or the product page saved as PDF on the day you read it |
| `material` | The `material` column is filled in | The brand's material specification or a test report naming the material |
| `safety_cert` | The description or profile uses a safety word (ISI, BIS, certified, certification, non-toxic, BPA-free, safety-tested, lead-free, child-safe) | The certificate or test report itself, showing the product (or its model number), the standard, the issuer and the date |
| `developmental` | The description or profile uses a development word (develops, improves, boosts, enhances, builds fine/gross, helps your child learn/develop) | A source the client is willing to stand behind; otherwise remove the wording |

The list of words is the same one the site uses (`packages/core/src/claims.ts`). Each text field is checked on its
own.

## For each document, record

- [ ] Which product it is for (name and `source_url`).
- [ ] Claim type (one of the four above).
- [ ] The exact claim it supports, as it will appear, for example "ISI marked (IS NNNN)" (FICTIONAL placeholder).
- [ ] Issue date (`YYYY-MM-DD`).
- [ ] Expiry date, or "does not expire". Test reports and certificates usually have one; check.
- [ ] The file: PDF or image, readable, all pages, not a screenshot of a screenshot.
- [ ] Who checked it. An approver (a different person from the curator who prepared it, where possible) approves
      it in the admin screens; until then it is `pending` and does not count.

## Red flags: do not accept

- [ ] A certificate for a different product, model or brand.
- [ ] An expired certificate, or one with no date.
- [ ] A marketplace listing or a reseller's claim instead of the brand's or the lab's document.
- [ ] Text that says "certified" with no standard or issuer named.
- [ ] Anything you cannot read in full.

## Brand authorisation (one per brand)

- [ ] Signed by someone at the brand who can authorise listing.
- [ ] Names the URLs or URL prefix it covers (`scope_prefix` in `brands.sql`).
- [ ] Start and end dates. When it ends, every product of the brand stops showing.
- [ ] Kept as a PDF; M2 uploads it and links it to the brand.
