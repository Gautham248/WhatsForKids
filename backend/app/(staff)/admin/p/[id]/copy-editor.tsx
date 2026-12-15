'use client';
// The editor's copy (M2-T06b): the editorial profile draft and the reason lines. Staff write drafts only; approval is
// M2-T08. Each save answers with the claims its text asserts and which lack current evidence, shown at once (plan
// 3.2). The claims and the evidence are worked out in SQL; this screen only shows them.

import { CLAIM_LABEL, type ClaimType } from '@wfk/core/types';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Claims, CopyData, PlayIdea, Point, ProfileFields, ReasonRow } from '@/src/admin/copy';
import type { VocabItem } from '@/src/admin/product';
import type { ReasonTag } from '@/src/db/types';
import { ErrorList, errorOf, type ShownError } from '../../move-error';

const TAGS: readonly [ReasonTag, string][] = [
  ['gift', 'Gift'],
  ['age_fit', 'Age fit'],
  ['budget', 'Budget'],
  ['skill', 'Skill'],
  ['interest', 'Interest']
];
const label = (c: ClaimType) => CLAIM_LABEL[c] ?? c;
const send = (url: string, method: 'POST' | 'PUT' | 'DELETE', body: unknown) =>
  fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);

/** The edit-time claim warning: every restricted claim the text makes, and those with no current evidence. */
export const ClaimWarning = ({ claims, subject, draft = false }: { claims: Claims; subject: string; draft?: boolean }) => {
  const restricted = claims.asserted.filter((c) => c !== 'age_suitability');
  if (claims.missing.length > 0) {
    return (
      <div className="claim-warn" role="status">
        <b>
          {subject} makes {claims.missing.length === 1 ? 'a claim' : 'claims'} with no current evidence: {claims.missing.map(label).join(', ')}.
        </b>{' '}
        {draft ? 'Once approved, it would hide this product from parents until that evidence is current.' : 'Parents will not see this product while that is so.'} Add the
        evidence, or change the wording.
      </div>
    );
  }
  if (restricted.length > 0) {
    return (
      <div className="small muted" role="status">
        {subject} makes restricted claims, each with current evidence: {restricted.map(label).join(', ')}.
      </div>
    );
  }
  return null;
};

const emptyPoints = (p: Point[]) => [...p, ...Array.from({ length: Math.max(0, 3 - p.length) }, () => ({ title: '', body: '' }))].slice(0, 3);
const emptyIdeas = (p: PlayIdea[]) => [...p, ...Array.from({ length: Math.max(0, 3 - p.length) }, () => ({ title: '', prompt: '' }))].slice(0, 3);
/** Blank points and play ideas are not sent. */
const trimmed = (f: ProfileFields): ProfileFields => ({
  ...f,
  points: f.points.filter((x) => x.title.trim() || x.body.trim()),
  playIdeas: f.playIdeas.filter((x) => x.title.trim() || x.prompt.trim())
});

const ProfileForm = ({ productId, copy }: { productId: string; copy: CopyData }) => {
  const router = useRouter();
  const start = copy.draft ?? copy.approved;
  const [f, setF] = useState<ProfileFields>({
    intro: start?.intro ?? '',
    whyPicked: start?.whyPicked ?? '',
    points: emptyPoints(start?.points ?? []),
    playIdeas: emptyIdeas(start?.playIdeas ?? []),
    playSource: start?.playSource ?? 'type',
    bestForBand: start?.bestForBand ?? null
  });
  const [claims, setClaims] = useState<Claims | null>(copy.draftClaims);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ShownError | null>(null);
  const [saved, setSaved] = useState('');
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSaved('');
    const res = await send(`/api/admin/products/${productId}/profile`, 'PUT', trimmed(f));
    setBusy(false);
    if (!res?.ok) {
      setError(await errorOf(res, 'The save failed.'));
      return;
    }
    const body = (await res.json()) as { version: number; changed: boolean; claims: Claims };
    setClaims(body.claims);
    setSaved(body.changed ? `Draft version ${body.version} saved. It needs an approver before parents see it.` : 'No changes to save.');
    router.refresh();
  };
  const point = (i: number, k: keyof Point, v: string) => setF((x) => ({ ...x, points: x.points.map((p, j) => (j === i ? { ...p, [k]: v } : p)) }));
  const idea = (i: number, k: keyof PlayIdea, v: string) => setF((x) => ({ ...x, playIdeas: x.playIdeas.map((p, j) => (j === i ? { ...p, [k]: v } : p)) }));
  return (
    <form className="card" onSubmit={save}>
      <h2>Editorial profile</h2>
      <p className="small muted">
        {copy.approved ? `Parents see approved version ${copy.approved.version}.` : 'No approved version yet: the gate needs one.'}{' '}
        {copy.draft ? `Editing draft version ${copy.draft.version}.` : 'Saving starts a new draft version; approved versions are never edited.'}
      </p>
      <label className="f">
        Intro
        <textarea maxLength={600} value={f.intro} onChange={(e) => setF({ ...f, intro: e.target.value })} />
      </label>
      <label className="f">
        Why we picked it
        <textarea maxLength={600} value={f.whyPicked} onChange={(e) => setF({ ...f, whyPicked: e.target.value })} />
      </label>
      <div className="grid g2">
        <fieldset className="stack">
          <legend>Points (up to 3)</legend>
          {f.points.map((p, i) => (
            <div key={i} className="pair">
              <input type="text" aria-label={`Point ${i + 1} title`} placeholder="Title" maxLength={80} value={p.title} onChange={(e) => point(i, 'title', e.target.value)} />
              <textarea aria-label={`Point ${i + 1} text`} placeholder="Text" maxLength={400} value={p.body} onChange={(e) => point(i, 'body', e.target.value)} />
            </div>
          ))}
        </fieldset>
        <fieldset className="stack">
          <legend>Play ideas (up to 3)</legend>
          {f.playIdeas.map((p, i) => (
            <div key={i} className="pair">
              <input type="text" aria-label={`Play idea ${i + 1} title`} placeholder="Title" maxLength={80} value={p.title} onChange={(e) => idea(i, 'title', e.target.value)} />
              <textarea aria-label={`Play idea ${i + 1} prompt`} placeholder="Prompt" maxLength={400} value={p.prompt} onChange={(e) => idea(i, 'prompt', e.target.value)} />
            </div>
          ))}
        </fieldset>
      </div>
      <div className="grid g4">
        <label className="f">
          Play ideas are about
          <select value={f.playSource} onChange={(e) => setF({ ...f, playSource: e.target.value as ProfileFields['playSource'] })}>
            <option value="type">The kind of toy</option>
            <option value="product">This product</option>
          </select>
        </label>
        <label className="f">
          Best for
          <select value={f.bestForBand ?? ''} onChange={(e) => setF({ ...f, bestForBand: e.target.value || null })}>
            <option value="">(not set)</option>
            {copy.bands.map((b) => (
              <option key={b.slug} value={b.slug}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      {claims && <ClaimWarning claims={claims} subject="This draft" draft />}
      <div className="row" style={{ marginTop: 8 }}>
        <button className="btn primary" type="submit" disabled={busy}>
          Save draft
        </button>
        {saved && (
          <span className="small" role="status">
            {saved}
          </span>
        )}
      </div>
      <ErrorList error={error} />
    </form>
  );
};

type LineDraft = { tag: ReasonTag; interest: string | null; text: string };

const LineFields = ({ value, onChange, interests, idPrefix }: { value: LineDraft; onChange: (v: LineDraft) => void; interests: VocabItem[]; idPrefix: string }) => (
  <>
    <select aria-label={`${idPrefix} tag`} value={value.tag} onChange={(e) => onChange({ ...value, tag: e.target.value as ReasonTag, interest: e.target.value === 'interest' ? (value.interest ?? interests[0]?.slug ?? null) : null })}>
      {TAGS.map(([t, l]) => (
        <option key={t} value={t}>
          {l}
        </option>
      ))}
    </select>
    {value.tag === 'interest' && (
      <select aria-label={`${idPrefix} interest`} value={value.interest ?? ''} onChange={(e) => onChange({ ...value, interest: e.target.value })}>
        {interests.map((i) => (
          <option key={i.slug} value={i.slug}>
            {i.name}
          </option>
        ))}
      </select>
    )}
    <input type="text" aria-label={`${idPrefix} text`} placeholder="Reason text shown on the card" maxLength={200} value={value.text} onChange={(e) => onChange({ ...value, text: e.target.value })} style={{ flex: 1, minWidth: 240 }} />
  </>
);

const LineRow = ({ productId, line, interests }: { productId: string; line: ReasonRow; interests: VocabItem[] }) => {
  const router = useRouter();
  const [v, setV] = useState<LineDraft>({ tag: line.tag, interest: line.interest, text: line.text });
  const [claims, setClaims] = useState<Claims>(line.claims);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ShownError | null>(null);
  const url = `/api/admin/products/${productId}/reason-lines/${line.id}`;
  const act = async (method: 'PUT' | 'DELETE') => {
    setBusy(true);
    setError(null);
    const res = await send(url, method, method === 'PUT' ? v : {});
    setBusy(false);
    if (!res?.ok) {
      setError(await errorOf(res, 'The change failed.'));
      return;
    }
    if (method === 'PUT') setClaims(((await res.json()) as { claims: Claims }).claims);
    router.refresh();
  };
  return (
    <li className="line">
      {line.approved ? (
        <div className="row">
          <span className="badge good">Approved</span>
          <span className="badge note">
            {line.tag}
            {line.interest ? `: ${line.interest}` : ''}
          </span>
          <span>{line.text}</span>
        </div>
      ) : (
        <div className="row">
          <span className="badge warn">Draft</span>
          <LineFields value={v} onChange={setV} interests={interests} idPrefix={`Line ${line.text.slice(0, 20)}`} />
          <button className="btn sm" type="button" disabled={busy || !v.text.trim()} onClick={() => act('PUT')}>
            Save
          </button>
          <button className="btn sm danger" type="button" disabled={busy} onClick={() => act('DELETE')}>
            Delete
          </button>
        </div>
      )}
      <ClaimWarning claims={claims} subject="This line" draft={!line.approved} />
      <ErrorList error={error} />
    </li>
  );
};

const ReasonLines = ({ productId, copy, interests }: { productId: string; copy: CopyData; interests: VocabItem[] }) => {
  const router = useRouter();
  const blank: LineDraft = { tag: 'gift', interest: null, text: '' };
  const [v, setV] = useState<LineDraft>(blank);
  const [claims, setClaims] = useState<Claims | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ShownError | null>(null);
  const approved = copy.reasons.filter((r) => r.approved).length;
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await send(`/api/admin/products/${productId}/reason-lines`, 'POST', v);
    setBusy(false);
    if (!res?.ok) {
      setError(await errorOf(res, 'The line was not added.'));
      return;
    }
    setClaims(((await res.json()) as { claims: Claims }).claims);
    setV(blank);
    router.refresh();
  };
  return (
    <div className="card">
      <h2>Reason lines (shown on result cards)</h2>
      <p className="small muted">
        {approved} approved; the gate needs 3. New lines are drafts until an approver approves them. A line is chosen from these by tag at query time; no text is generated per query.
      </p>
      <ul className="lines">
        {copy.reasons.map((l) => (
          <LineRow key={`${l.id}:${l.text}:${l.tag}:${l.interest ?? ''}`} productId={productId} line={l} interests={interests} />
        ))}
      </ul>
      <form className="row" onSubmit={add} style={{ marginTop: 8 }}>
        <LineFields value={v} onChange={setV} interests={interests} idPrefix="New line" />
        <button className="btn sm primary" type="submit" disabled={busy || !v.text.trim()}>
          Add draft line
        </button>
      </form>
      {claims && <ClaimWarning claims={claims} subject="The line just added" draft />}
      <ErrorList error={error} />
    </div>
  );
};

export const CopyEditor = ({ productId, copy, interests }: { productId: string; copy: CopyData; interests: VocabItem[] }) => (
  <>
    <ProfileForm productId={productId} copy={copy} />
    <ReasonLines productId={productId} copy={copy} interests={interests} />
  </>
);
