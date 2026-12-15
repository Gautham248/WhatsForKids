'use client';
// The board itself: filters, one column per stage, a tile per product, and a "Move to" control on each tile.
// Everything it shows about the gate and visibility arrives from SQL (src/admin/pipeline.ts); it computes none of it.
// After a move, a confirmation names the product and its new stage, with a link that shows the tile even when it lands
// past a column's cut-off, and a link to the editor.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { inr, STAGE_LABEL } from '@wfk/core/types';
import type { BoardRow } from '@/src/admin/pipeline';
import type { StaffRole } from '@/src/auth/require-staff';
import type { ProductStatus } from '@/src/db/types';
import { ErrorList, errorOf, type ShownError } from './move-error';

const PER_COLUMN = 40; // tiles shown per column before "Show all"
const COLUMNS: readonly ProductStatus[] = ['discovered', 'screened', 'selected', 'evidence_check', 'expert_review', 'commercial_onboarding', 'published', 'suspended'];
const ON_SALE: ReadonlySet<ProductStatus> = new Set(['published', 'suspended']);

export type Moved = { id: string; name: string; to: ProductStatus };

const MoveControl = ({ row, role, onMoved }: { row: BoardRow; role: StaffRole; onMoved: (m: Moved) => void }) => {
  const router = useRouter();
  const [to, setTo] = useState<ProductStatus | ''>('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<ShownError | null>(null);
  const [busy, setBusy] = useState(false);
  // Curators see only the moves they may make (plan 2.3); the route enforces this whatever the screen shows.
  const targets = COLUMNS.filter((s) => s !== row.status && (role !== 'curator' || (!ON_SALE.has(s) && !ON_SALE.has(row.status))));
  if (targets.length === 0) return null;
  const move = async () => {
    if (!to) return;
    setBusy(true);
    setError(null);
    const res = await fetch('/api/admin/stages', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ productId: row.id, to, ...(reason.trim() ? { reason: reason.trim() } : {}) })
    }).catch(() => null);
    setBusy(false);
    if (res?.ok) {
      setTo('');
      setReason('');
      onMoved({ id: row.id, name: row.name, to });
      router.refresh();
      return;
    }
    setError(await errorOf(res, 'The move failed.'));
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
      <ErrorList error={error} />
    </div>
  );
};

export const PipelineBoard = ({ rows, role }: { rows: BoardRow[]; role: StaffRole }) => {
  const [q, setQ] = useState('');
  const [hideSyn, setHideSyn] = useState(false);
  const [all, setAll] = useState(false);
  const [moved, setMoved] = useState<Moved | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  useEffect(() => {
    if (!focus) return;
    const tile = document.getElementById(`tile-${focus}`);
    tile?.scrollIntoView({ block: 'center' });
    tile?.focus();
  }, [focus, rows]);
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
      {moved && (
        <div className="notice" role="status">
          Moved <b>{moved.name}</b> to {STAGE_LABEL[moved.to]}.{' '}
          <button className="btn sm" type="button" onClick={() => setFocus(moved.id)}>
            Show it on the board
          </button>{' '}
          <Link href={`/admin/p/${moved.id}`}>Open in the editor</Link>{' '}
          <button className="btn sm" type="button" aria-label="Dismiss" onClick={() => setMoved(null)}>
            ×
          </button>
        </div>
      )}
      <div className="board">
        {COLUMNS.map((s) => {
          const items = shown.filter((p) => p.status === s);
          // The cut-off never hides the tile the confirmation points at.
          const visible = all ? items : items.filter((p, i) => i < PER_COLUMN || p.id === focus);
          return (
            <div key={s} className="col">
              <h3>
                {STAGE_LABEL[s]} <span>{items.length}</span>
              </h3>
              {visible.map((p) => (
                <div key={p.id} id={`tile-${p.id}`} className={p.id === focus ? 'tile focus' : 'tile'} tabIndex={p.id === focus ? -1 : undefined}>
                  <Link href={`/admin/p/${p.id}`} className="name">
                    {p.name}
                  </Link>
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
                      {p.gateFailing.length > 0 ? (
                        <ul className="fails">
                          {p.gateFailing.map((f) => (
                            <li key={f}>{f}</li>
                          ))}
                        </ul>
                      ) : (
                        `Gate passes; last checked ${p.daysSinceCheck} days ago`
                      )}
                    </div>
                  )}
                  {s === 'suspended' && <div className="small muted">{p.suspendedReason}</div>}
                  <MoveControl
                    row={p}
                    role={role}
                    onMoved={(m) => {
                      setMoved(m);
                      setFocus(null);
                    }}
                  />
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
