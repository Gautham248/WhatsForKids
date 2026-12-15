# CLAUDE.md: start here

This repo is a **clickable demo** of the "What's for Kids" discovery platform (a curated kids-product
catalogue with a chat front door). It is **dummy data only, no database**. All state lives in the browser (localStorage key `wfk-demo-v6`).
There is one optional server route, `app/api/parse`, which calls a real model (Claude Haiku) for chat
messages the rules cannot read. It is **off by default** (Ops → Parser model: Simulated) and refuses to
run unless `ANTHROPIC_API_KEY` and `PARSER_MODEL_ENABLED=1` are set on the server. The key never reaches
the browser. Its purpose is to show designers and engineers how the real system is meant to work, and
to be a place to experiment with the logic before it is rebuilt on Postgres.

The real system is a separate build (Next.js + Postgres + worker on one VPS). The logic in `lib/` is
deliberately plain TypeScript with no browser dependencies so it can be lifted into the real backend.

## Read these in order

| Doc | Read it to learn |
| --- | --- |
| `docs/01-overview.md` | What the product is, the two lanes, the money rule, the hard constraints |
| `docs/02-database.md` + `migrations/` | The production database as built (the numbered migrations are the source of truth; `docs/schema.sql` is a generated dump of them), and how demo types map to tables |
| `docs/03-parser.md` | How a chat message becomes slots (implemented vs target design) |
| `docs/04-ranking-and-gate.md` | Filter/score/diversity, reason lines, evidence rule, publish gate, visibility |
| `docs/05-scraper.md` | Adapters, fixtures, regression, refresh/diff queue, safety guards |
| `docs/06-demo-internals.md` | File map, state model, Ops switches, how to run and test |
| `docs/07-experiments.md` | Concrete things to try, change and extend, with the files to touch |

## Commands

    npm install
    npm run dev          # http://localhost:3000
    npm run test:logic   # scripts/smoke.ts: parser, ranking, gate, scraper (no browser needed)
    npm run test:golden  # scripts/golden.ts: parser accuracy on 246 labelled messages (--strict for targets)
    npm run test:ranking # scripts/ranking-eval.ts: ranking properties on the synthetic catalogue (--compare for weights)
    npm run build        # must stay green

Node >= 22.12 (pg-boss needs it, and Vercel deprecated Node 20 for new deployments on 2026-10-01). Next 16, React 19, TypeScript, plain CSS. There is no test runner other than the three `tsx` scripts.

## Rules for working in this repo

1. **Keep `lib/` pure.** No `window`, no React, no fetch inside `lib/parser.ts`, `lexicon.ts`, `rank.ts`,
   `gate.ts`, `chat.ts`, `scraper.ts`, `admin.ts`, `csv.ts`. Only `lib/store.tsx` touches the browser
   (it is also the only caller of `/api/parse`). Server code lives in `app/api/`, never in `lib/`.
2. **Never store raw chat.** The `Slots` object is the only thing persisted about a conversation.
   Do not add a field that keeps the user's text, and never log message text on the server.
3. **The model never writes user-visible text.** It returns slots only (a closed JSON form checked by
   `validateModelSlots`), and its values only fill slots the rules left empty. Replies are templates in
   `lib/chat.ts`; card reasons are curated `ReasonLine` rows.
4. **No record, no line.** "What we checked" comes only from current evidence (`evidenceCurrent` in
   `lib/gate.ts`). Do not render a safety, material or developmental claim without an evidence row.
5. **Age band is curator-set, never scraped.** The scraper may *suggest* one; it must not set it.
6. **Controlled vocabulary.** Category, interest, band and budget values come from `lib/types.ts`.
   If you add one, update the parser dictionaries, seed data, and add a new numbered migration with the seed rows
   together (never edit an applied migration; `docs/schema.sql` is regenerated with `npm -w backend run db:dump-schema`).
7. **Run `npm run test:logic`, `npm run test:golden` and `npm run build` after any change in `lib/`** (and
   `npm run test:ranking` after any change to ranking, the gate or the seed).
   Add a case to `scripts/smoke.ts` (or a labelled message to `scripts/golden-cases.ts`) for any new
   behaviour. Do not run `npm run build` while `npm run dev` is running: it overwrites `.next`.
8. If you change the shape of saved data (`Data`, `Ops`), bump `DATA_VERSION` in `lib/seed.ts` and the `KEY`
   in `lib/store.tsx` so existing browsers reseed. Saved data with the current version survives reloads.
9. **Never commit `.env.local` or `.vercel/`.** The API key belongs in Vercel environment variables only.
10. **Synthetic products are dummy test data.** `lib/synthetic.ts` generates about 200 products (ids start
    with `syn-`, `synthetic: true`, brands `b-syn-*`) behind `ops.syntheticCatalogue` (Admin > Ops). They exist
    only to exercise ranking, diversity, no-match and exposure logic. **Never export them (or their evidence,
    profiles, reasons or routes) to a production database**, and treat any ranking weight tuned on them as
    provisional. Tests that expect specific hand-made products use `makeSeed(now, { synthetic: false })`.

## Known simplifications (do not mistake these for the design)

- By default the "LLM" is `llmParse`, a simulated normaliser in front of the same rules. Token counts and
  rupee cost are computed realistically; no API is called. The real model (Ops switch "Real") needs a key.
- The network fetch in the scraper is a lookup into saved fixture pages (`lib/fixtures.ts`).
- Google login, consent and every brand, photo and certificate are fake.
- Visibility, evidence expiry and staleness are derived on read from a demo clock (`ops.clockOffsetDays`).
  In production they are a DB view, a DB function and a nightly sweep.
- The demo vocabulary is 10 categories and 10 interests; production targets about 30-50 interest tags.
