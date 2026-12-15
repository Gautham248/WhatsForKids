'use client';
// The board itself: filters, one column per stage, a tile per product, and a "Move to" control on each tile.
// Everything it shows about the gate and visibility arrives from SQL (src/admin/pipeline.ts); it computes none of it.

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { inr, STAGE_LABEL } from '@wfk/core/types';
import type { BoardRow } from '@/src/admin/pipeline';
import type { StaffRole } from '@/src/auth/require-staff';
import type { ProductStatus } from '@/src/db/types';

const PER_COLUMN = 40; // tiles shown per column before "Show all"
const COLUMNS: readonly ProductStatus[] = ['discovered', 'screened', 'selected', 'evidence_check', 'expert_review', 'commercial_onboarding', 'published', 'suspended'];
const ON_SALE: ReadonlySet<ProductStatus> = new Set(['published', 'suspended']);

type MoveError = { error?: { message?: string; detail?: string[] } };

const MoveControl = ({ row, role }: { row: BoardRow; role: StaffRole }) => {
  const router = useRouter();
  const [to, setTo] = useState<ProductStatus | ''>('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Curators see only the moves they may make (plan 2.3); the route enforces this whatever the screen shows.
  const targets = COLUMNS.filter((s) => s !== row.status && (role !== 'curator' || (!ON_SALE.has(s) && !ON_SALE.has(row.status))));
  if (targets.length === 0) return null;
  const move = async () => {
    if (!to) return;
    setBusy(true);
    setError('');
    const res = await fetch('/api/admin/stages', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ productId: row.id, to, ...(reason.trim() ? { reason: reason.trim() } : {}) })
    });
    setBusy(false);
    if (res.ok) {
      setTo('');
      setReason('');
      router.refresh();
      return;
    }
    const body = (await res.json().catch(() => ({}))) as MoveError;
    setError([body.error?.message ?? 'The move failed.', ...(body.error?.detail ?? [])].join(' '));
  };
  return (
    <div className="move">
      <select aria-label={`Move ${row.name} to`} value={to} onChange={(e) => setTo(e.target.value as ProductStatus)}>
        <option value="">Move to…</option>
        {targets.map((s) => (
          <option key={s} value={s}>
            {STAGE_LABEL[s]}
          </option>
        ))}
      </select>
      {to && <input type="text" placeholder={to === 'suspended' ? 'Reason for unpublishing' : 'Reason (needed to skip stages)'} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />}
      {to && (
        <button className="btn sm primary" disabled={busy} onClick={move}>
          Move
        </button>
      )}
      {error && <div className="error">{error}</div>}
    </div>
  );
};

export const PipelineBoard = ({ rows, role }: { rows: BoardRow[]; role: StaffRole }) => {
  const [q, setQ] = useState('');
  const [hideSyn, setHideSyn] = useState(false);
  const [all, setAll] = useState(false);
  const needle = q.trim().toLowerCase();
  const shown = rows.filter((p) => (!hideSyn || !p.synthetic) && (!needle || `${p.name} ${p.id} ${p.brandName ?? ''} ${p.category ?? ''}`.toLowerCase().includes(needle)));
  const live = rows.filter((p) => p.live).length;
  return (
    <>
      <div className="row">
        <h1 style={{ margin: 0 }}>Curation pipeline</h1>
        <span className="badge good">{live} live to parents</span>
        <span className="badge">{rows.length} products</span>
      </div>
      <p className="note">
        Lifecycle: Discovered → Screened → Selected → Evidence check → Expert review → Commercial onboarding → Published. Stages can be skipped with a recorded reason (B3); the publish
        gate cannot: the database refuses a publish that fails it. Publishing and unpublishing need an approver. &ldquo;Live&rdquo; is what the database shows parents.
      </p>
      <div className="row" style={{ gap: 12, marginBottom: 8 }}>
        <input type="search" placeholder="Filter by name, id, brand or category" value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 260 }} />
        <label className="row">
          <input type="checkbox" checked={hideSyn} onChange={(e) => setHideSyn(e.target.checked)} /> Hide synthetic
        </label>
        {shown.length !== rows.length && (
          <span className="small muted">
            {shown.length} of {rows.length} shown
          </span>
        )}
      </div>
      <div className="board">
        {COLUMNS.map((s) => {
          const items = shown.filter((p) => p.status === s);
          return (
            <div key={s} className="col">
              <h3>
                {STAGE_LABEL[s]} <span>{items.length}</span>
              </h3>
              {(all ? items : items.slice(0, PER_COLUMN)).map((p) => (
                <div key={p.id} className="tile">
                  {/* The product editor (/admin/p/<id>) arrives in T06; the name becomes a link then. */}
                  <b>{p.name}</b>
                  <div className="small muted">
                    {p.brandName ?? '(no brand on file)'} · {inr(p.priceRs)}
                  </div>
                  <div className="row" style={{ marginTop: 4 }}>
                    {p.synthetic && <span className="badge warn">Synthetic</span>}
                    {s === 'published' ? (
                      <span className={`badge ${p.live ? 'good' : 'bad'}`}>{p.live ? 'Live' : 'Hidden'}</span>
                    ) : (
                      <span className="badge">
                        Gate {p.gatePassed}/{p.gateTotal}
                      </span>
                    )}
                  </div>
                  {s === 'published' && !p.live && (
                    <div className="small" style={{ color: 'var(--bad)' }}>
                      {p.gateFailing.length > 0 ? p.gateFailing.join('; ') : `Gate passes; last checked ${p.daysSinceCheck} days ago`}
                    </div>
                  )}
                  {s === 'suspended' && <div className="small muted">{p.suspendedReason}</div>}
                  <MoveControl row={p} role={role} />
                </div>
              ))}
              {!all && items.length > PER_COLUMN && (
                <button className="btn sm" onClick={() => setAll(true)}>
                  Show all {items.length}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
};
