# Curation guide

How to choose products and fill in the sheet so they rank well and pass the publish checks. The column rules are in
`README.md`; this guide is about judgement. All examples are FICTIONAL.

## 1. Before you start: is the brand ready?

- The brand has signed an authorisation letter that covers the product pages you will list, and it has not expired.
- A developer has added the brand with `brands.sql` (until M2). Ask for its exact name as stored, and use it in the
  `brand` column.
- Every product's `source_url` is on the brand's own site. Marketplace or reseller pages are rejected
  (`host_mismatch`), and the site never follows a link the brand gives us: buy links are built by the server.

## 2. Choosing products

- Pick products you would recommend to a friend. The catalogue is curated; size is not the goal.
- Spread them across categories and age bands. Search shows at most 2 products per brand in a result list (more
  only when there are too few other matches), so one brand cannot fill a page, and a thin category leaves parents
  with "no match".
- Skip products whose page has no clear price, age guidance or photo: they cannot pass the publish checks.

## 3. Filling in each column well

**Age (months).** Use the brand's own age guidance, converted to months ("3-6 years" is `36` to `72`; "6+" is `72`
to `180`). Never guess younger than the brand says. Age is set by a curator: the scraper may suggest one but never
sets it. Every product needs age evidence before it can be published (`evidence-checklist.md`).

**Category.** The one category a parent would look under first. If two fit, choose the one that describes how the
child plays with it (a drum is `music`, not `sensory`).

**Interests.** At most 3, and only the ones a parent would name ("a gift for a dinosaur-mad 6 year old"). More tags
do not mean more matches; they dilute the reason line. The importer accepts up to 10, so this rule is yours to keep.
(A warning above 3 is proposed for M2.)

**Price and `price_as_of`.** The price on the brand's page on the day you read it, and that date. Products not
refreshed for more than 30 days stop showing ("stale") until someone checks them again.

**`short_description`.** One or two plain sentences on what the product is. Do not copy marketing claims. These
words make the text a *restricted claim* that needs a document before the product can show:

- safety: `ISI`, `BIS`, `certified`, `certification`, `non-toxic`, `BPA-free`, `safety-tested`, `lead-free`,
  `child-safe`;
- development: `develops`, `improves`, `boosts`, `enhances`, `builds fine/gross` (motor skills), `helps your child
  learn/develop`.

If you have the certificate, keep the word and add the evidence. If not, describe the product instead ("a set of
wooden blocks" rather than "non-toxic blocks").

**Material.** Fill it in only when you can back it with a document (a test report or the brand's specification
sheet). A filled-in material always needs material evidence.

**Giftable.** `true` when the product works as a gift: boxed, complete, nothing for the giver to assemble. Gift and
occasion searches favour giftable products.

**Curator boost (0 to 10).** Leave it at 0. Use 1 to 3 for a product you specifically want to surface, and write
down why. It is added to the ranking score; it never overrides the age, budget or category filters, and it never
makes an unpublished product visible.

## 4. What happens after import

Imported products start in the `discovered` stage and parents cannot see them. Before a product can be published it
must pass all 11 checks. The CSV covers 6 of them:

| Check | Covered by |
| --- | --- |
| Name and brand set | CSV |
| Age band set | CSV |
| Price and as-of date set | CSV |
| Source URL set | CSV |
| Category set | CSV |
| Brand authorisation current | `brands.sql` (developer, until M2) |
| Photo set | M2 admin screens |
| Editorial profile approved | M2 admin screens |
| At least 3 approved reason lines | M2 admin screens |
| Active purchase route and disclosure | M2 admin screens |
| Evidence for every restricted claim | M2 admin screens (gather the documents now: `evidence-checklist.md`) |

So the useful work now is: choose products, fill in the sheet, and collect the evidence documents.

## 5. Common import errors and their fixes

| Error code | Meaning | Fix |
| --- | --- | --- |
| `bad_header` | The first row is not exactly the template header (or M1's older form, accepted until the M2 staging acceptance) | Copy the header from `product-template.csv` |
| `file_too_large` / `too_many_rows` | Over 2 MB or 500 rows | Split the file |
| `wrong_column_count` | The row has more or fewer cells than the header | A comma inside a value needs the whole value in double quotes |
| `missing_value` | A required cell is empty | Fill it in |
| `unknown_brand` / `ambiguous_brand` | No brand, or two brands, have this name | Use the exact stored name, or the brand id |
| `bad_url` | Not an `http(s)://` address | Paste the full product page address |
| `host_mismatch` | The page is not on the brand's site | Use the brand's own page |
| `duplicate_url` | The address is in the file twice, or already in the catalogue | Remove the copy; to change an existing product, use an export with its `id` |
| `unknown_id` | The `id` is not one of our products | Leave `id` blank for new products |
| `bad_price` | Not a number above 0 with at most 2 decimals | Write `2499`, not `Rs 2,499` or `about 2500` |
| `bad_date` | Not `YYYY-MM-DD`, or in the future | Write `2026-12-10`, not `10/12/2026` |
| `unknown_category` / `unknown_interest` | Not in the allowed list | Use a slug from `README.md` |
| `bad_interests` | More than 10 interests, or one repeated | Keep at most 3, each once |
| `unknown_occasion` / `bad_occasions` | Not `birthday`, `festival` or `return_gift`, or one repeated | Use those slugs, each once |
| `many_interests` (a **warning**, not an error) | More than 3 interests; the row is still imported | Trim to the 3 a parent would name, then import the file again |
| `bad_age` | Not whole months with `0 <= min < max <= 180` | Check the order and the units (months, not years) |
| `too_long` | Over the length limit | Shorten it |
| `bad_boolean` | `giftable` is not `true`, `false` or blank | Write `true` or `false` |
| `bad_boost` | `curator_boost` is not 0 to 10 | Write a whole number from 0 to 10 |
