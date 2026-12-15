// Admin catalogue (plans/m2-plan.md 3.1, M2-T05): the pipeline board's data and POST /api/admin/stages. The
// editor, evidence and approvals join this file in T06 to T08.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { makeSeed } from '@wfk/core/demo-data/seed';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST as stagesPost } from '@/app/api/admin/stages/route';
import { loadPipeline } from '@/src/admin/pipeline';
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
