# Curation pack: start here

This folder is for the client's curators. It explains how to prepare products for What's for Kids and how they get
into the database before the admin screens exist (milestone M2).

**Every brand, product, URL and date in this folder is FICTIONAL.** The examples use the made-up brand
"Toyworks Example (FICTIONAL)" on `toyworks.example`, a domain reserved for examples that can never belong to
anyone. Do not copy example text into real rows.

| File | What it is for |
| --- | --- |
| `product-template.csv` | The empty product sheet: the header row only. Fill one row per product. |
| `examples/sample-products.csv` | 10 fictional rows, one per category, that import cleanly. |
| `examples/sample-products-broken.csv` | The same rows with one mistake each, to show what the importer reports. |
| `brands.sql` | The template a developer runs to add one brand and its authorisation (see "Brands" below). |
| `curation-guide.md` | How to choose products and fill in each column well. |
| `evidence-checklist.md` | Which documents each product needs before parents can see it. |
| `import-dry-run.md` | The exact commands, run on a local copy, with their real output. |
| `client-accounts-checklist.md` | The accounts the client creates and owns (we never create them). |

## The product sheet

Save as CSV, UTF-8, comma-separated, with the header row exactly as in `product-template.csv`. At most 500 rows and
2 MB per file. The whole file is checked first: **if any row has a mistake, nothing is imported**, and every mistake
is listed with its line number (line 1 is the header, so the first product is line 2).

| Column | Required | Rule | Example (fictional) |
| --- | --- | --- | --- |
| `id` | no | Blank for a new product. To change a product, use the `id` from an export (see below). | (blank) |
| `brand` | yes | The brand's exact name or its id. The brand must already exist (see "Brands"). | `Toyworks Example (FICTIONAL)` |
| `source_url` | yes | The product page on the brand's own site (same host or a subdomain). Each URL once. | `https://toyworks.example/products/stack-tower` |
| `name` | yes | Up to 200 characters. | `FICTIONAL Stack Tower` |
| `price_inr` | yes | Rupees, a number above 0, at most 2 decimals, no commas or symbols. | `899` |
| `price_as_of` | yes | The date you read the price, `YYYY-MM-DD`, not in the future. | `2026-12-10` |
| `category` | for publishing | One slug from the list below. Blank imports, but the product cannot be published. | `building` |
| `age_min_months` | for publishing | Whole months, `0 <= min < max <= 180`. Set both or leave both blank. | `24` |
| `age_max_months` | for publishing | See above. 180 (15 years) is the open top end, so "ages 6+" is `72` to `180`. | `72` |
| `interests` | no | Slugs from the list below, separated by `|`. The importer allows 10; **curators use at most 3**, and more than 3 gets a warning (the row still imports). | `dinosaurs|stories` |
| `occasions` | no | Slugs from the list below, separated by `|`, each once. Blank means none. Stored now; search does not use them yet (see below). | `birthday|festival` |
| `material` | no | Up to 200 characters. **Filling it in means the product needs material evidence.** | (blank) |
| `pieces` | no | Up to 200 characters. | `24 blocks` |
| `availability_note` | no | Up to 200 characters. | `Ships in 5 days` |
| `short_description` | no | Up to 1,000 characters. Words like "certified" or "develops" need evidence (see the guide). | `A set of stacking blocks in six colours.` |
| `giftable` | no | `true`, `false` or blank (blank means false). | `true` |
| `curator_boost` | no | A whole number from 0 to 10; blank means 0. Use it rarely (see the guide). | `0` |

An export has one more column, `status`, at the end. The importer ignores it, so an exported file can be edited and
imported again.

**Older files.** Files made before the `occasions` column (M1's template and exports) still import, and leave every
product's occasions as they are. Those older forms are retired after the M2 staging acceptance; curators will be told
before then. Use the current `product-template.csv` for new files.

**The result.** A finished import reports `created N, updated N, unchanged N`, then any warnings with their line
numbers. Warnings (for example more than 3 interests) never stop an import; errors stop the whole file.

### Allowed values

These come from the database (`migrations/0003_vocabulary_seed.sql`). The importer rejects anything else. New values
need a developer and a new migration.

- **Categories:** `building`, `pretend`, `art`, `books`, `outdoor`, `puzzles`, `music`, `stem`, `soft`, `sensory`.
- **Interests:** `dinosaurs`, `animals`, `music`, `art`, `building`, `vehicles`, `space`, `nature`, `stories`,
  `pretend`.
- **Occasions:** `birthday`, `festival`, `return_gift`.
- **Age bands parents pick** (for choosing months): 0-2 years = 0-35, 3-5 = 36-71, 6-8 = 72-107, 9-12 = 108-155,
  13-14 = 156-179. A product shows for every band its months overlap.

### What the CSV cannot set

- **Occasions are stored, but search does not use them yet.** Search still treats an occasion as "this is a gift",
  which uses the `giftable` column. Occasion matching is a separate pre-launch task (decision D3) that needs the
  owner's approval; when it arrives, the occasions you set now are what it matches. Set them as you curate.
- **Budget caps cannot be set by CSV, because they are not stored per product.** Search compares the product's
  `price_inr` with the parent's budget. The parent picks Rs 500, 1,000, 2,000 or 5,000, or types an amount, which is
  rounded **down** to one of those four (so "under 1500" searches up to Rs 1,000). A correct price is all a product
  needs.
- **Photos, editorial profiles, reason lines, purchase routes and evidence** are not CSV columns. They arrive with
  the M2 admin screens. Until then imported products stay in the `discovered` stage and **parents cannot see them**.

### Changing products you already imported

A blank `id` always means "new product". Importing the same file twice fails with `duplicate_url` on every row
(`import-dry-run.md` shows this). To change products, ask for an export, edit the rows (keep the `id`), and import
that file. Importing an export unchanged changes nothing.

## Brands

**Until M2 only a developer creates brands.** The CSV `brand` column must name a brand that already exists, and M1
has no brand screen. Send the developer the brand's name, its website, the platform its shop runs on, and the signed
authorisation letter with its dates and the URLs it covers. The developer copies `brands.sql`, fills in the five
values at the top and runs it. It refuses a second brand with the same website. After the authorisation's
`expires_on` date, the brand's products stop showing to parents until a new authorisation is added.

## Who imports

Until M2, a developer runs the import (`import-dry-run.md`). The curator sends the CSV and gets back the result:
either "done" or the list of row errors to fix.
