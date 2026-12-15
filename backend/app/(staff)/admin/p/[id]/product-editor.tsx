'use client';
// The editor's screen: stage and publish controls, the gate view, the details form (fields, interests, occasions), the
// purchase route with its disclosure, the profile draft and reason lines (copy-editor.tsx), and the status log. It shows what the server sends and posts what staff type;
// the gate, visibility and every rule are decided in SQL and in the API routes, never here.

import { STAGE_LABEL } from '@wfk/core/types';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { CopyData } from '@/src/admin/copy';
import type { EditorData, ProductFields, RouteFields } from '@/src/admin/product';
import type { StaffRole } from '@/src/auth/require-staff';
import type { ProductStatus, RouteKind } from '@/src/db/types';
import { ErrorList, errorOf, type ShownError } from '../../move-error';
import { ClaimWarning, CopyEditor } from './copy-editor';

const STAGES: readonly ProductStatus[] = ['discovered', 'screened', 'selected', 'evidence_check', 'expert_review', 'commercial_onboarding', 'published', 'suspended'];
const ON_SALE: ReadonlySet<ProductStatus> = new Set(['published', 'suspended']);
const KINDS: readonly [RouteKind, string][] = [
  ['affiliate', 'Affiliate'],
  ['referral', 'Referral'],
  ['direct', 'Direct'],
  ['none', 'None (no deal)']
];

type Saved = { kind: 'saved'; text: string; warning?: string } | { kind: 'error'; error: ShownError } | null;

const send = async (url: string, method: 'POST' | 'PUT', body: unknown) =>
  fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);

const SaveState = ({ state }: { state: Saved }) =>
  state === null ? null : state.kind === 'error' ? (
    <ErrorList error={state.error} />
  ) : (
    <div className="small" role="status">
      {state.text}
      {state.warning && <div className="warn-text">{state.warning}</div>}
    </div>
  );

const StageCard = ({ data, role }: { data: EditorData; role: StaffRole }) => {
  const router = useRouter();
  const [to, setTo] = useState<ProductStatus | ''>('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<Saved>(null);
  const approver = role !== 'curator';
  const targets = STAGES.filter((s) => s !== data.status && (approver || (!ON_SALE.has(s) && !ON_SALE.has(data.status))));
  const move = async (target: ProductStatus, why: string) => {
    setBusy(true);
    setState(null);
    const res = await send('/api/admin/stages', 'POST', { productId: data.id, to: target, ...(why.trim() ? { reason: why.trim() } : {}) });
    setBusy(false);
    if (res?.ok) {
      setTo('');
      setReason('');
      setState({ kind: 'saved', text: `Moved to ${STAGE_LABEL[target]}.` });
      router.refresh();
    } else {
      setState({ kind: 'error', error: await errorOf(res, 'The move failed.') });
    }
  };
  return (
    <div className="card">
      <h2>Stage</h2>
      <div className="row" style={{ marginBottom: 8 }}>
        {STAGES.filter((s) => s !== 'suspended' || data.status === 'suspended').map((s) => (
          <span key={s} className={`badge ${s === data.status ? (s === 'suspended' ? 'bad' : 'good') : ''}`}>
            {STAGE_LABEL[s]}
          </span>
        ))}
      </div>
      {data.status === 'suspended' && data.suspendedReason && <p className="small muted">Suspended: {data.suspendedReason}</p>}
      {approver && (
        <div className="row" style={{ marginBottom: 8 }}>
          {(data.status === 'commercial_onboarding' || data.status === 'suspended') && (
            <button className="btn primary sm" type="button" disabled={busy} onClick={() => move('published', reason)}>
              {data.status === 'suspended' ? 'Republish' : 'Publish'}
            </button>
          )}
          {data.status === 'published' && (
            <button className="btn danger sm" type="button" disabled={busy} onClick={() => move('suspended', reason)}>
              Unpublish
            </button>
          )}
          <span className="small muted">
            {data.status === 'commercial_onboarding' || data.status === 'suspended' || data.status === 'published'
              ? 'Publishing passes through the gate in the database; unpublishing records the reason below.'
              : 'To publish from this stage, choose Published below and give the reason for skipping.'}
          </span>
        </div>
      )}
      {targets.length > 0 && (
        <div className="row">
          <select aria-label="Move to stage" value={to} onChange={(e) => setTo(e.target.value as ProductStatus)}>
            <option value="">Move to…</option>
            {targets.map((s) => (
              <option key={s} value={s}>
                {STAGE_LABEL[s]}
              </option>
            ))}
          </select>
          <input type="text" aria-label="Reason" placeholder="Reason (needed to skip stages; recorded when unpublishing)" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} style={{ flex: 1, minWidth: 200 }} />
          <button className="btn sm" type="button" disabled={busy || !to} onClick={() => to && move(to, reason)}>
            Move
          </button>
        </div>
      )}
      {!approver && <p className="small muted">Publishing and unpublishing need an approver.</p>}
      <SaveState state={state} />
    </div>
  );
};

const GateCard = ({ data }: { data: EditorData }) => (
  <div className="card gate">
    <h2>Publish gate</h2>
    <p className="small muted">
      {data.gate.filter((g) => g.ok).length} of {data.gate.length} pass. These rows come from <code>publish_gate()</code> in the database; a publish that fails any of them is refused there.
    </p>
    <ul>
      {data.gate.map((g) => (
        <li key={g.key}>
          <span className={g.ok ? 'ok' : 'no'} aria-hidden>
            {g.ok ? '✓' : '✗'}
          </span>{' '}
          <span className="sr-only">{g.ok ? 'Passes:' : 'Fails:'}</span> {g.label} <span className="muted small">— {g.detail}</span>
        </li>
      ))}
    </ul>
  </div>
);

const Checkboxes = ({ legend, items, picked, onChange }: { legend: string; items: EditorData['vocab']['interests']; picked: string[]; onChange: (next: string[]) => void }) => (
  <fieldset className="checks">
    <legend>{legend}</legend>
    {items.map((it) => (
      <label key={it.slug}>
        <input type="checkbox" checked={picked.includes(it.slug)} onChange={(e) => onChange(e.target.checked ? [...picked, it.slug] : picked.filter((s) => s !== it.slug))} /> {it.name}
      </label>
    ))}
  </fieldset>
);

const DetailsForm = ({ data }: { data: EditorData }) => {
  const router = useRouter();
  const [f, setF] = useState<ProductFields>(data.fields);
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<Saved>(null);
  const set = <K extends keyof ProductFields>(k: K, v: ProductFields[K]) => setF((x) => ({ ...x, [k]: v }));
  const num = (v: string) => (v.trim() === '' ? null : Number(v));
  const max = data.maxInterests;
  const tooMany = f.interests.length > max;
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setState(null);
    const res = await send(`/api/admin/products/${data.id}`, 'PUT', f);
    setBusy(false);
    if (!res?.ok) {
      setState({ kind: 'error', error: await errorOf(res, 'The save failed.') });
      return;
    }
    const body = (await res.json()) as { changed: string[]; warnings: string[] };
    setState({
      kind: 'saved',
      text: body.changed.length ? `Saved: ${body.changed.join(', ')}.` : 'No changes to save.',
      ...(body.warnings.includes('many_interests') ? { warning: `Saved with more than ${max} interests; the curation guide allows at most ${max}.` } : {})
    });
    router.refresh();
  };
  return (
    <form className="card" onSubmit={save}>
      <h2>Details</h2>
      <div className="grid g4">
        <label className="f">
          Name
          <input type="text" required maxLength={200} value={f.name} onChange={(e) => set('name', e.target.value)} />
        </label>
        <label className="f">
          Price (₹)
          <input type="number" required min={0.01} step={0.01} value={f.priceRs} onChange={(e) => set('priceRs', Number(e.target.value))} />
          <span className="small muted">As of {data.priceAsOf}; a new price is dated today.</span>
        </label>
        <label className="f">
          Age from (months)
          <input type="number" min={0} max={216} value={f.ageMinMonths ?? ''} onChange={(e) => set('ageMinMonths', num(e.target.value))} />
        </label>
        <label className="f">
          Age to (months)
          <input type="number" min={1} max={216} value={f.ageMaxMonths ?? ''} onChange={(e) => set('ageMaxMonths', num(e.target.value))} />
        </label>
        <label className="f">
          Category
          <select value={f.category ?? ''} onChange={(e) => set('category', e.target.value || null)}>
            <option value="">(none)</option>
            {data.vocab.categories.map((c) => (
              <option key={c.slug} value={c.slug}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label className="f">
          Material
          <input type="text" maxLength={500} value={f.material} onChange={(e) => set('material', e.target.value)} />
          <span className="small muted">A restricted claim: it needs current material evidence to publish.</span>
        </label>
        <label className="f">
          Pieces
          <input type="text" maxLength={200} value={f.pieces} onChange={(e) => set('pieces', e.target.value)} />
        </label>
        <label className="f">
          Cleaning
          <input type="text" maxLength={500} value={f.cleaning} onChange={(e) => set('cleaning', e.target.value)} />
        </label>
        <label className="f">
          Availability note
          <input type="text" maxLength={500} value={f.availabilityNote} onChange={(e) => set('availabilityNote', e.target.value)} />
        </label>
        <label className="f">
          Personalisation (empty if none)
          <input type="text" maxLength={300} value={f.personalisationNote ?? ''} onChange={(e) => set('personalisationNote', e.target.value || null)} />
        </label>
        <label className="f">
          Source URL
          <input type="url" required maxLength={2000} value={f.sourceUrl} onChange={(e) => set('sourceUrl', e.target.value)} />
        </label>
        <label className="f check">
          <input type="checkbox" checked={f.giftable} onChange={(e) => set('giftable', e.target.checked)} /> Suits a gift
        </label>
      </div>
      <label className="f">
        Short description
        <textarea maxLength={2000} value={f.shortDescription} onChange={(e) => set('shortDescription', e.target.value)} />
      </label>
      <Checkboxes legend="Interests" items={data.vocab.interests} picked={f.interests} onChange={(v) => set('interests', v)} />
      {tooMany && (
        <p className="warn-text" role="status">
          {f.interests.length} interests: the curation guide allows at most {max} (the ones a parent would name). It still saves.
        </p>
      )}
      <Checkboxes legend="Occasions (stored only; search does not match them yet)" items={data.vocab.occasions} picked={f.occasions} onChange={(v) => set('occasions', v)} />
      <div className="row" style={{ marginTop: 8 }}>
        <button className="btn primary" type="submit" disabled={busy}>
          Save details
        </button>
        <SaveState state={state} />
      </div>
    </form>
  );
};

const RouteForm = ({ data }: { data: EditorData }) => {
  const router = useRouter();
  const fresh: RouteFields = { kind: 'none', status: 'active', url: data.fields.sourceUrl, disclosure: data.standardDisclosure.none };
  const [r, setR] = useState<RouteFields | null>(data.route);
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<Saved>(null);
  if (!r) {
    return (
      <div className="card">
        <h2>Purchase route and disclosure</h2>
        <p className="small muted">No route yet. A product cannot publish without an active route and its disclosure.</p>
        <button className="btn" type="button" onClick={() => setR(fresh)}>
          Add a route
        </button>
      </div>
    );
  }
  // Changing the kind replaces the disclosure only while it is still the standard wording for the old kind.
  const setKind = (kind: RouteKind) => setR((x) => (x ? { ...x, kind, disclosure: x.disclosure === data.standardDisclosure[x.kind] ? data.standardDisclosure[kind] : x.disclosure } : x));
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setState(null);
    const res = await send(`/api/admin/products/${data.id}/purchase-route`, 'PUT', r);
    setBusy(false);
    if (!res?.ok) {
      setState({ kind: 'error', error: await errorOf(res, 'The save failed.') });
      return;
    }
    const body = (await res.json()) as { changed: boolean };
    setState({ kind: 'saved', text: body.changed ? 'Route saved.' : 'No changes to save.' });
    router.refresh();
  };
  return (
    <form className="card" onSubmit={save}>
      <h2>Purchase route and disclosure</h2>
      <div className="grid g4">
        <label className="f">
          Kind
          <select value={r.kind} onChange={(e) => setKind(e.target.value as RouteKind)}>
            {KINDS.map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="f">
          Status
          <select value={r.status} onChange={(e) => setR({ ...r, status: e.target.value as RouteFields['status'] })}>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
        </label>
        <label className="f wide">
          Destination URL (the server builds the redirect; this screen never opens it)
          <input type="url" required maxLength={2000} value={r.url} onChange={(e) => setR({ ...r, url: e.target.value })} />
        </label>
      </div>
      <label className="f">
        Disclosure shown to parents
        <textarea required maxLength={1000} value={r.disclosure} onChange={(e) => setR({ ...r, disclosure: e.target.value })} />
      </label>
      <div className="row" style={{ marginTop: 8 }}>
        <button className="btn primary" type="submit" disabled={busy}>
          Save route
        </button>
        <SaveState state={state} />
      </div>
    </form>
  );
};

export const ProductEditor = ({ data, copy, role }: { data: EditorData; copy: CopyData; role: StaffRole }) => (
  <div className="editor">
    <p className="small">
      <Link href="/admin">← Pipeline</Link>
    </p>
    <div className="row">
      <h1 style={{ margin: 0 }}>{data.fields.name}</h1>
      <span className="badge">{STAGE_LABEL[data.status]}</span>
      {data.synthetic && <span className="badge warn">Synthetic</span>}
      <span className={`badge ${data.live ? 'good' : 'warn'}`}>{data.live ? 'Live to parents' : 'Not visible to parents'}</span>
    </div>
    <p className="small muted">{data.brandName}</p>
    <ClaimWarning claims={copy.pageClaims} subject="The page parents see now" />
    <div className="grid g2">
      <StageCard data={data} role={role} />
      <GateCard data={data} />
    </div>
    <DetailsForm data={data} />
    <RouteForm data={data} />
    <CopyEditor productId={data.id} copy={copy} interests={data.vocab.interests} />
    <div className="card">
      <h2>Status log</h2>
      <table>
        <thead>
          <tr>
            <th>When (IST)</th>
            <th>From → to</th>
            <th>Who</th>
            <th>Reason</th>
          </tr>
        </thead>
        <tbody>
          {data.log.map((l, i) => (
            <tr key={i}>
              <td className="small">{l.at}</td>
              <td className="small">
                {l.from ? STAGE_LABEL[l.from] : '—'} → {STAGE_LABEL[l.to]}
              </td>
              <td className="small">{l.who ?? 'System'}</td>
              <td className="small">{l.skippedReason ?? l.reason ?? ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </div>
);
