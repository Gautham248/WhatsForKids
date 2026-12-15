// Admin catalogue (plans/m2-plan.md 3.1): the pipeline board's data and POST /api/admin/stages (M2-T05), the product
// editor's details, purchase route and publish (M2-T06a). Evidence and approvals join this file in T07 and T08. Editor
// tests make their own products (makeProduct below) and leave the shared demo catalogue alone.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeSeed } from '@wfk/core/demo-data/seed';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PUT as routePut } from '@/app/api/admin/products/[id]/purchase-route/route';
import { PUT as productPut } from '@/app/api/admin/products/[id]/route';
import { POST as stagesPost } from '@/app/api/admin/stages/route';
import { GET as productPageGet } from '@/app/api/products/[id]/route';
import { loadPipeline } from '@/src/admin/pipeline';
import { loadEditor, type ProductFields } from '@/src/admin/product';
import { isSkip, roleForMove } from '@/src/admin/stages';
import type { StaffRole } from '@/src/auth/require-staff';
import { STAFF_COOKIE, startStaffSession } from '@/src/auth/staff-session';
import { loadConfig } from '@/src/config';
import { loadDemoData } from '@/src/demo-data/load';
import { createRuntime, setRuntime, type Runtime } from '@/src/runtime';
import { createTestDb, type TestDb } from '../helpers/test-db';

const ORIGIN = 'http://localhost:3100';
const CTX = { params: Promise.resolve({}) };
const BACKEND = join(import.meta.dirname, '..', '..');

let testDb: TestDb;
let runtime: Runtime;
const q = async <T = Record<string, unknown>>(text: string, values: unknown[] = []) => (await testDb.client.query(text, values)).rows as T[];
const n = async (text: string, values: unknown[] = []) => Number((await q<{ n: string }>(text, values))[0]?.n);

const tokens: Partial<Record<StaffRole, { token: string; userId: string }>> = {};
const staffAs = async (role: StaffRole) => {
  const existing = tokens[role];
  if (existing) return existing;
  const email = `${role}@example.com`;
  await q(`INSERT INTO staff_allowlist (email_lower, role) VALUES ($1, $2)`, [email, role]);
  const [user] = await q<{ id: string }>(`INSERT INTO app_user (google_sub, email, role) VALUES ($1, $2, $3) RETURNING id`, [`dev:${email}`, email, role]);
  if (!user) throw new Error('no user');
  const { token } = await startStaffSession(runtime.db, user.id);
  tokens[role] = { token, userId: user.id };
  return tokens[role];
};

const move = async (role: StaffRole, body: unknown) => {
  const { token } = await staffAs(role);
  const res = await stagesPost(
    new Request(`${ORIGIN}/api/admin/stages`, {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: `${STAFF_COOKIE}=${token}` },
      body: JSON.stringify(body)
    }),
    CTX
  );
  return { status: res.status, body: (await res.json()) as { ok?: boolean; error?: { code: string; detail?: string[] } } };
};

const statusOf = async (id: string) => (await q<{ status: string }>('SELECT status FROM product WHERE id = $1', [id]))[0]?.status;
/** Everything a move writes; a refused move must leave all of it as it was. */
const writes = async (id: string) => ({
  status: await statusOf(id),
  log: await n('SELECT count(*) AS n FROM product_status_log WHERE product_id = $1', [id]),
  audit: await n(`SELECT count(*) AS n FROM audit_log WHERE entity = 'product' AND entity_id = $1`, [id]),
  version: await n('SELECT version AS n FROM catalogue_state')
});
const productIn = async (status: string, offset = 0) => {
  const [row] = await q<{ id: string }>(`SELECT id FROM product WHERE status = $1 ORDER BY id OFFSET $2 LIMIT 1`, [status, offset]);
  if (!row) throw new Error(`no ${status} product in the demo data`);
  return row.id;
};
const failingGate = async (id: string) =>
  (await q<{ label: string }>('SELECT label FROM publish_gate($1) WHERE NOT ok ORDER BY key', [id])).map((r) => r.label);

beforeAll(async () => {
  testDb = await createTestDb({ env: 'ci' });
  runtime = createRuntime(loadConfig({ WFK_ENV: 'ci', DATABASE_URL: testDb.url, PUBLIC_ORIGIN: ORIGIN, DB_STATEMENT_TIMEOUT_MS: '30000' }), 'wfk-test');
  setRuntime(runtime);
  // The gate and visibility use the database clock, so the demo data is dated today.
  await loadDemoData(runtime.db, makeSeed(new Date(), { synthetic: false }));
});
afterAll(async () => {
  setRuntime(undefined);
  await runtime.close();
  await testDb.drop();
});

describe('pipeline board data', () => {
  it('has every product once, with the gate counts and failing labels of publish_gate() and live = product_visible', async () => {
    const rows = await loadPipeline(runtime.db);
    expect(rows.length).toBe(await n('SELECT count(*) AS n FROM product'));
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
    const live = new Set((await q<{ id: string }>('SELECT id FROM product_visible')).map((r) => r.id));
    expect(live.size).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.live).toBe(live.has(r.id));
      const gate = await q<{ ok: boolean; label: string }>('SELECT ok, label FROM publish_gate($1) ORDER BY key', [r.id]);
      expect([r.gatePassed, r.gateTotal, r.gateFailing]).toEqual([gate.filter((g) => g.ok).length, gate.length, gate.filter((g) => !g.ok).map((g) => g.label)]);
    }
    expect(rows.some((r) => r.gateFailing.length > 0)).toBe(true);
  });
});

describe('the move rules (ported from the demo, apps/demo/lib/admin.ts)', () => {
  it.each([
    ['discovered', 'screened', false],
    ['discovered', 'selected', true],
    ['selected', 'discovered', false],
    ['commercial_onboarding', 'published', false],
    ['expert_review', 'published', true],
    ['published', 'suspended', false],
    ['suspended', 'published', false],
    ['suspended', 'screened', false],
    ['suspended', 'selected', true]
  ] as const)('%s -> %s is a skip: %s', (from, to, skip) => {
    expect(isSkip(from, to)).toBe(skip);
  });

  it('curators move stages; publishing, unpublishing and re-listing need an approver (plan 2.3)', () => {
    expect(roleForMove('discovered', 'commercial_onboarding')).toBe('curator');
    expect(roleForMove('commercial_onboarding', 'published')).toBe('approver');
    expect(roleForMove('published', 'suspended')).toBe('approver');
    expect(roleForMove('suspended', 'screened')).toBe('approver');
    expect(roleForMove('discovered', 'suspended')).toBe('approver');
  });
});

describe('POST /api/admin/stages', () => {
  it('moves a product one stage: the status, one status-log row and one audit row, in one transaction', async () => {
    const id = await productIn('discovered');
    const before = await writes(id);
    const curator = await staffAs('curator');
    expect(await move('curator', { productId: id, to: 'screened' })).toEqual({ status: 200, body: { ok: true, from: 'discovered', to: 'screened' } });
    expect(await writes(id)).toMatchObject({ status: 'screened', log: before.log + 1, audit: before.audit + 1 });
    expect((await writes(id)).version).toBeGreaterThan(before.version);
    const [log] = await q('SELECT from_status, to_status, actor_id, skipped_reason, reason FROM product_status_log WHERE product_id = $1 ORDER BY id DESC LIMIT 1', [id]);
    expect(log).toEqual({ from_status: 'discovered', to_status: 'screened', actor_id: curator.userId, skipped_reason: null, reason: null });
    const [audit] = await q(
      `SELECT a.actor_id, a.action, a.before, a.after,
              (a.txid::text::numeric % 4294967296) = (SELECT l.xmin::text::numeric FROM product_status_log l WHERE l.product_id = a.entity_id::uuid ORDER BY l.id DESC LIMIT 1) AS same_tx
       FROM audit_log a WHERE a.entity = 'product' AND a.entity_id = $1 ORDER BY a.id DESC LIMIT 1`,
      [id]
    );
    expect(audit).toEqual({ actor_id: curator.userId, action: 'product.stage', before: { status: 'discovered' }, after: { status: 'screened', skipped: false }, same_tx: true });
  });

  it('refuses a skip without a reason and writes nothing; with a reason it records it', async () => {
    const id = await productIn('selected');
    const before = await writes(id);
    expect(await move('curator', { productId: id, to: 'expert_review' })).toMatchObject({ status: 400, body: { error: { code: 'skip_reason_required' } } });
    expect(await move('curator', { productId: id, to: 'expert_review', reason: '   ' })).toMatchObject({ status: 400 });
    expect(await writes(id)).toEqual(before);
    expect(await move('curator', { productId: id, to: 'expert_review', reason: 'Brand sent the full spec sheet' })).toMatchObject({ status: 200 });
    expect(await q('SELECT skipped_reason FROM product_status_log WHERE product_id = $1 ORDER BY id DESC LIMIT 1', [id])).toEqual([{ skipped_reason: 'Brand sent the full spec sheet' }]);
    expect((await q<{ after: unknown }>(`SELECT after FROM audit_log WHERE entity_id = $1 ORDER BY id DESC LIMIT 1`, [id]))[0]?.after).toEqual({ status: 'expert_review', skipped: true });
  });

  it('refuses a move to the same stage, an unknown product and a malformed body, writing nothing', async () => {
    const id = await productIn('screened');
    const before = await writes(id);
    expect(await move('curator', { productId: id, to: 'screened' })).toMatchObject({ status: 409, body: { error: { code: 'same_stage' } } });
    expect(await move('curator', { productId: '00000000-0000-4000-8000-999999999999', to: 'screened' })).toMatchObject({ status: 404 });
    for (const bad of [{ productId: id, to: 'live' }, { productId: 'nope', to: 'screened' }, { productId: id, to: 'selected', extra: 1 }, { productId: id }]) {
      expect((await move('curator', bad)).status).toBe(400);
    }
    expect(await writes(id)).toEqual(before);
  });

  it('a curator cannot publish, unpublish or move a suspended product; nothing is written', async () => {
    const ready = await productIn('commercial_onboarding');
    const live = await productIn('published');
    const before = [await writes(ready), await writes(live)];
    expect(await move('curator', { productId: ready, to: 'published' })).toMatchObject({ status: 403, body: { error: { code: 'forbidden' } } });
    expect(await move('curator', { productId: live, to: 'suspended', reason: 'x' })).toMatchObject({ status: 403 });
    expect(await move('curator', { productId: live, to: 'expert_review' })).toMatchObject({ status: 403 });
    expect([await writes(ready), await writes(live)]).toEqual(before);
  });

  it('the SQL gate refuses a failing publish: 409 with the gate\'s own labels, and nothing is written', async () => {
    const id = await productIn('commercial_onboarding');
    const failing = await failingGate(id);
    expect(failing.length).toBeGreaterThan(0);
    const before = await writes(id);
    const res = await move('approver', { productId: id, to: 'published' });
    expect(res).toMatchObject({ status: 409, body: { error: { code: 'gate_failed' } } });
    expect([...(res.body.error?.detail ?? [])].sort()).toEqual([...failing].sort());
    expect(await writes(id)).toEqual(before);
  });

  it('an approver unpublishes a live product (with a reason) and publishes it again through the gate', async () => {
    const id = (await q<{ id: string }>('SELECT id FROM product_visible ORDER BY id LIMIT 1'))[0]?.id ?? '';
    expect(await failingGate(id)).toEqual([]);
    expect(await move('approver', { productId: id, to: 'suspended', reason: 'Brand paused sales' })).toMatchObject({ status: 200 });
    expect(await q('SELECT status, suspended_reason FROM product WHERE id = $1', [id])).toEqual([{ status: 'suspended', suspended_reason: 'Brand paused sales' }]);
    expect(await n('SELECT count(*) AS n FROM product_visible WHERE id = $1', [id])).toBe(0);
    expect(await move('owner', { productId: id, to: 'published' })).toMatchObject({ status: 200 });
    expect(await q('SELECT status, suspended_reason FROM product WHERE id = $1', [id])).toEqual([{ status: 'published', suspended_reason: null }]);
    expect(await n('SELECT count(*) AS n FROM product_visible WHERE id = $1', [id])).toBe(1);
    const logs = await q('SELECT from_status, to_status, reason FROM product_status_log WHERE product_id = $1 ORDER BY id DESC LIMIT 2', [id]);
    expect(logs).toEqual([
      { from_status: 'suspended', to_status: 'published', reason: null },
      { from_status: 'published', to_status: 'suspended', reason: 'Brand paused sales' }
    ]);
  });

  it('unpublishing without a reason records the demo\'s default', async () => {
    const id = (await q<{ id: string }>('SELECT id FROM product_visible ORDER BY id OFFSET 1 LIMIT 1'))[0]?.id ?? '';
    expect(await move('approver', { productId: id, to: 'suspended' })).toMatchObject({ status: 200 });
    expect(await q('SELECT suspended_reason FROM product WHERE id = $1', [id])).toEqual([{ suspended_reason: 'Unpublished by admin' }]);
  });
});

describe('one gate, in SQL (plan R3, hard constraint 4)', () => {
  it('no admin page, route or module imports the TypeScript gate', () => {
    const dirs = [join(BACKEND, 'app', '(staff)'), join(BACKEND, 'app', 'api', 'admin'), join(BACKEND, 'src', 'admin')];
    const files = dirs.flatMap((dir) =>
      readdirSync(dir, { withFileTypes: true, recursive: true })
        .filter((e) => e.isFile() && /\.tsx?$/.test(e.name))
        .map((e) => join(e.parentPath, e.name))
    );
    expect(files.length).toBeGreaterThan(5);
    expect(files.filter((f) => /@wfk\/core\/gate|core\/src\/gate/.test(readFileSync(f, 'utf8')))).toEqual([]);
  });
});

// ---- Product editor (M2-T06a). Every product below is made here; none comes from the demo catalogue. ----

let made = 0;
/**
 * A product of this test's own, with its own brand. `complete` adds everything publish_gate() asks for (current
 * authorisation, photo, approved profile, 3 approved reason lines, active route, approved age evidence); without it the
 * product has a name, price, URL and ages only, so several gate checks fail.
 */
const makeProduct = async ({ status = 'commercial_onboarding', complete = false }: { status?: string; complete?: boolean } = {}) => {
  made += 1;
  const owner = await staffAs('owner');
  const [brand] = await q<{ id: string }>(`INSERT INTO brand (name, url, platform) VALUES ($1, $2, 'custom') RETURNING id`, [`Editor Test Brand ${made}`, `https://editor-${made}.example`]);
  const [product] = await q<{ id: string }>(
    `INSERT INTO product (brand_id, source_url, name, price_paise, price_as_of, age_min_months, age_max_months, status)
     VALUES ($1, $2, $3, 49900, app_today(now()), 36, 96, 'discovered') RETURNING id`,
    [brand?.id, `https://editor-${made}.example/p/${made}`, `Editor test product ${made}`]
  );
  const id = product?.id ?? '';
  if (complete) {
    await q(`INSERT INTO brand_authorisation (brand_id, granted_on, expires_on) VALUES ($1, app_today(now()) - 30, app_today(now()) + 365)`, [brand?.id]);
    const [photo] = await q<{ id: string }>(`INSERT INTO asset (kind, storage_key, mime, bytes, sha256) VALUES ('photo', $1, 'image/jpeg', 1, 'x') RETURNING id`, [`test/editor-${made}.jpg`]);
    const [category] = await q<{ slug: string }>(`SELECT slug FROM category ORDER BY slug LIMIT 1`);
    await q(`UPDATE product SET photo_asset_id = $2, category_slug = $3 WHERE id = $1`, [id, photo?.id, category?.slug]);
    await q(
      `INSERT INTO editorial_profile (product_id, version, state, intro, why_picked, drafted_by, approved_by, approved_at)
       VALUES ($1, 1, 'approved', 'A plain test product.', 'Chosen for the editor tests.', 'test', $2, now())`,
      [id, owner.userId]
    );
    for (const tag of ['gift', 'budget', 'age_fit']) {
      await q(`INSERT INTO reason_line (product_id, tag, text, approved_by, approved_at) VALUES ($1, $2, $3, $4, now())`, [id, tag, `A ${tag} reason.`, owner.userId]);
    }
    await q(`INSERT INTO purchase_route (product_id, url, kind, disclosure_text) VALUES ($1, $2, 'none', 'We have no commercial arrangement with this brand.')`, [id, `https://editor-${made}.example/buy`]);
    await q(
      `INSERT INTO evidence (product_id, claim_type, claim_text, issued_on, status, approver_id, approved_at)
       VALUES ($1, 'age_suitability', 'Age grading reviewed against the maker''s guidance.', app_today(now()) - 10, 'approved', $2, now())`,
      [id, owner.userId]
    );
  }
  await q(`UPDATE product SET status = $2 WHERE id = $1`, [id, status]);
  return id;
};

const call = async (handler: typeof productPut, path: string, role: StaffRole, body: unknown, id: string) => {
  const { token } = await staffAs(role);
  const res = await handler(
    new Request(`${ORIGIN}${path}`, {
      method: 'PUT',
      headers: { origin: ORIGIN, 'content-type': 'application/json', cookie: `${STAFF_COOKIE}=${token}` },
      body: JSON.stringify(body)
    }),
    { params: Promise.resolve({ id }) }
  );
  return { status: res.status, body: (await res.json()) as Record<string, unknown> & { error?: { code: string; detail?: string[] } } };
};
const saveDetails = (role: StaffRole, id: string, body: unknown) => call(productPut, `/api/admin/products/${id}`, role, body, id);
const saveRouteAs = (role: StaffRole, id: string, body: unknown) => call(routePut, `/api/admin/products/${id}/purchase-route`, role, body, id);
const fieldsOf = async (id: string): Promise<ProductFields> => {
  const data = await loadEditor(runtime.db, id);
  if (!data) throw new Error('no editor data');
  return data.fields;
};
const audits = (id: string) => q<{ action: string; actor_id: string; before: unknown; after: unknown }>(`SELECT action, actor_id, before, after FROM audit_log WHERE entity_id = $1 ORDER BY id`, [id]);
const editWrites = async (id: string) => ({
  product: await q('SELECT * FROM product WHERE id = $1', [id]),
  interests: await q('SELECT interest_slug FROM product_interest WHERE product_id = $1 ORDER BY 1', [id]),
  occasions: await q('SELECT occasion_slug FROM product_occasion WHERE product_id = $1 ORDER BY 1', [id]),
  routes: await q('SELECT kind, status, url, disclosure_text FROM purchase_route WHERE product_id = $1 ORDER BY id', [id]),
  audit: await audits(id)
});

describe('the editor\'s data', () => {
  it('shows the gate exactly as publish_gate() returns it, and live = product_visible', async () => {
    const id = await makeProduct();
    const data = await loadEditor(runtime.db, id);
    expect(data?.gate).toEqual(await q('SELECT key, label, ok, detail FROM publish_gate($1)', [id]));
    expect(data?.live).toBe(false);
    expect(data?.vocab.interests.length).toBe(await n('SELECT count(*) AS n FROM interest_tag'));
    expect(data?.vocab.occasions.map((o) => o.slug).sort()).toEqual(['birthday', 'festival', 'return_gift']);
    expect(data?.standardDisclosure.none).toBe('We have no commercial arrangement with Editor Test Brand ' + String(made) + '. We earn nothing if you buy.');
    expect(await loadEditor(runtime.db, '00000000-0000-4000-8000-999999999999')).toBeNull();
  });
});

describe('PUT /api/admin/products/:id (details, interests, occasions)', () => {
  it('saves what changed, dates a new price today, and writes one audit row with only the changed fields', async () => {
    const id = await makeProduct();
    const curator = await staffAs('curator');
    await q(`UPDATE product SET price_as_of = app_today(now()) - 40 WHERE id = $1`, [id]);
    const version = await n('SELECT version AS n FROM catalogue_state');
    const next = { ...(await fieldsOf(id)), name: 'Renamed test product', priceRs: 549.5, interests: ['dinosaurs', 'space'], occasions: ['birthday'] };
    const res = await saveDetails('curator', id, next);
    expect(res).toEqual({ status: 200, body: { ok: true, changed: ['name', 'priceRs', 'interests', 'occasions'], warnings: [] } });
    expect(await fieldsOf(id)).toEqual(next);
    expect(await q(`SELECT price_paise, price_as_of = app_today(now()) AS today FROM product WHERE id = $1`, [id])).toEqual([{ price_paise: 54950, today: true }]);
    expect(await audits(id)).toEqual([
      {
        action: 'product.update',
        actor_id: curator.userId,
        before: { name: `Editor test product ${made}`, priceRs: 499, interests: [], occasions: [] },
        after: { name: 'Renamed test product', priceRs: 549.5, interests: ['dinosaurs', 'space'], occasions: ['birthday'] }
      }
    ]);
    expect(await n('SELECT version AS n FROM catalogue_state')).toBeGreaterThan(version);
  });

  it('a save that changes nothing writes nothing', async () => {
    const id = await makeProduct();
    await saveDetails('curator', id, { ...(await fieldsOf(id)), interests: ['art'] });
    const before = await editWrites(id);
    expect(await saveDetails('curator', id, await fieldsOf(id))).toEqual({ status: 200, body: { ok: true, changed: [], warnings: [] } });
    expect(await editWrites(id)).toEqual(before);
  });

  it('more than 3 interests saves with the many_interests warning; 3 saves without it', async () => {
    const id = await makeProduct();
    const base = await fieldsOf(id);
    expect((await saveDetails('curator', id, { ...base, interests: ['dinosaurs', 'animals', 'music'] })).body.warnings).toEqual([]);
    const four = await saveDetails('curator', id, { ...base, interests: ['dinosaurs', 'animals', 'music', 'art'] });
    expect(four).toMatchObject({ status: 200, body: { ok: true, warnings: ['many_interests'] } });
    expect((await fieldsOf(id)).interests).toEqual(['animals', 'art', 'dinosaurs', 'music']);
  });

  it('refuses unknown vocabulary, a bad age range, a bad URL, duplicates and extra keys, writing nothing', async () => {
    const id = await makeProduct();
    const base = await fieldsOf(id);
    const before = await editWrites(id);
    for (const bad of [
      { ...base, interests: ['dinosaurs', 'cricket'] },
      { ...base, occasions: ['wedding'] },
      { ...base, category: 'weapons' },
      { ...base, ageMinMonths: 96, ageMaxMonths: 36 },
      { ...base, sourceUrl: 'javascript:alert(1)' },
      { ...base, interests: ['art', 'art'] },
      { ...base, priceRs: 0 },
      { ...base, name: '   ' },
      { ...base, status: 'published' }
    ]) {
      expect((await saveDetails('curator', id, bad)).status).toBe(400);
    }
    expect(await editWrites(id)).toEqual(before);
  });

  it('refuses a source URL that another product already has (409), writing nothing', async () => {
    const id = await makeProduct();
    const other = await makeProduct();
    const before = await editWrites(id);
    const res = await saveDetails('curator', id, { ...(await fieldsOf(id)), name: 'Changed too', sourceUrl: (await fieldsOf(other)).sourceUrl });
    expect(res).toMatchObject({ status: 409, body: { error: { code: 'source_url_taken' } } });
    expect(await editWrites(id)).toEqual(before);
  });

  it('answers 404 for an unknown or malformed id', async () => {
    const base = await fieldsOf(await makeProduct());
    expect((await saveDetails('curator', '00000000-0000-4000-8000-999999999999', base)).status).toBe(404);
    expect((await saveDetails('curator', 'not-a-uuid', base)).status).toBe(404);
  });
});

describe('PUT /api/admin/products/:id/purchase-route', () => {
  const route = { kind: 'referral', status: 'active', url: 'https://shop.example/item', disclosure: 'The brand pays us a small referral fee. It does not change the price you pay.' };

  it('creates the route, then updates the same row; each save is one audit row, and an unchanged save writes nothing', async () => {
    const id = await makeProduct();
    const gateRoute = async () => (await q<{ ok: boolean }>(`SELECT ok FROM publish_gate($1) WHERE key = 'route'`, [id]))[0]?.ok;
    expect(await gateRoute()).toBe(false);
    expect(await saveRouteAs('curator', id, route)).toEqual({ status: 200, body: { ok: true, changed: true } });
    expect(await gateRoute()).toBe(true);
    expect(await saveRouteAs('curator', id, { ...route, kind: 'none', status: 'inactive' })).toEqual({ status: 200, body: { ok: true, changed: true } });
    expect(await gateRoute()).toBe(false);
    const before = await editWrites(id);
    expect(await saveRouteAs('curator', id, { ...route, kind: 'none', status: 'inactive' })).toEqual({ status: 200, body: { ok: true, changed: false } });
    expect(await editWrites(id)).toEqual(before);
    expect(before.routes).toEqual([{ kind: 'none', status: 'inactive', url: route.url, disclosure_text: route.disclosure }]);
    expect(before.audit.map((a) => [a.action, a.before, a.after])).toEqual([
      ['purchase_route.save', null, route],
      ['purchase_route.save', route, { ...route, kind: 'none', status: 'inactive' }]
    ]);
  });

  it('refuses a URL that is not http(s), an empty disclosure and an unknown kind; 404 for an unknown product', async () => {
    const id = await makeProduct();
    for (const bad of [{ ...route, url: 'ftp://shop.example' }, { ...route, disclosure: ' ' }, { ...route, kind: 'sponsored' }, { ...route, extra: true }]) {
      expect((await saveRouteAs('curator', id, bad)).status).toBe(400);
    }
    expect((await saveRouteAs('curator', '00000000-0000-4000-8000-999999999999', route)).status).toBe(404);
    expect(await editWrites(id)).toMatchObject({ routes: [], audit: [] });
  });
});

describe('publish from the editor, and the product page it produces', () => {
  it('refuses a publish with several failing checks: 409 lists every failing publish_gate() label, nothing is written', async () => {
    const id = await makeProduct();
    const failing = await failingGate(id);
    expect(failing.length).toBeGreaterThanOrEqual(5);
    const before = await writes(id);
    const res = await move('approver', { productId: id, to: 'published' });
    expect(res).toMatchObject({ status: 409, body: { error: { code: 'gate_failed' } } });
    expect(res.body.error?.detail).toHaveLength(failing.length);
    expect([...(res.body.error?.detail ?? [])].sort()).toEqual([...failing].sort());
    expect(await writes(id)).toEqual(before);
  });

  it('publishes a complete product; "What we checked" lists only current records (no record, no line)', async () => {
    const id = await makeProduct({ complete: true });
    expect(await failingGate(id)).toEqual([]);
    expect(await move('approver', { productId: id, to: 'published' })).toMatchObject({ status: 200 });
    const page = async () => {
      const res = await productPageGet(new Request(`${ORIGIN}/api/products/${id}`), { params: Promise.resolve({ id }) });
      return { status: res.status, body: (await res.json()) as { whatWeChecked?: { type: string }[] } };
    };
    // Only the age claim is asserted and recorded: one line, and none for material or safety.
    expect((await page()).body.whatWeChecked?.map((l) => l.type)).toEqual(['age_suitability']);
    // A record that is not approved is not a record: still one line.
    await q(`INSERT INTO evidence (product_id, claim_type, claim_text, issued_on) VALUES ($1, 'safety_cert', 'Pending licence check.', app_today(now()))`, [id]);
    expect((await page()).body.whatWeChecked?.map((l) => l.type)).toEqual(['age_suitability']);
    // The text now asserts a safety claim with no current record: no line for it, and no page at all.
    await saveDetails('curator', id, { ...(await fieldsOf(id)), shortDescription: 'Non-toxic paint, ISI certified.' });
    expect((await loadEditor(runtime.db, id))?.gate.find((g) => g.key === 'evidence')).toMatchObject({ ok: false, detail: 'missing or expired: safety_cert' });
    expect((await page()).status).toBe(404);
    // Back to plain text, then the age record expires: no current record, no line, and so no page.
    await saveDetails('curator', id, { ...(await fieldsOf(id)), shortDescription: 'A plain description.' });
    expect((await page()).status).toBe(200);
    await q(`UPDATE evidence SET expires_on = app_today(now()) - 1 WHERE product_id = $1 AND claim_type = 'age_suitability'`, [id]);
    expect((await page()).status).toBe(404);
  });

  it('unpublishes from the editor with a reason, and only an approver can', async () => {
    const id = await makeProduct({ complete: true, status: 'published' });
    expect(await move('curator', { productId: id, to: 'suspended', reason: 'x' })).toMatchObject({ status: 403 });
    expect(await move('approver', { productId: id, to: 'suspended', reason: 'Recall notice' })).toMatchObject({ status: 200 });
    expect((await loadEditor(runtime.db, id))?.suspendedReason).toBe('Recall notice');
  });
});
