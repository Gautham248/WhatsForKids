"use client";
import Link from "next/link";
import { useState } from "react";
import { useApp } from "@/lib/store";
import { Note } from "@/components/bits";
import { publishGate, visibility } from "@wfk/core/gate";
import { STAGES, STAGE_LABEL, Status, brandOf, inr } from "@wfk/core/types";

const PER_COLUMN = 40; // tiles shown per column before "Show all"

export default function Pipeline() {
  const { d } = useApp();
  const [q, setQ] = useState("");
  const [hideSyn, setHideSyn] = useState(false);
  const [all, setAll] = useState(false);
  const needle = q.trim().toLowerCase();
  const shown = d.products.filter((p) => (!hideSyn || !p.synthetic) && (!needle || `${p.name} ${p.id} ${brandOf(d, p.brandId).name} ${p.category}`.toLowerCase().includes(needle)));
  const cols: Status[] = [...STAGES, "suspended"];
  const live = d.products.filter((p) => visibility(d, p).visible).length;
  return (
    <>
      <div className="row">
        <h1 style={{ margin: 0 }}>Curation pipeline</h1>
        <span className="badge good">{live} live to parents</span>
        <span className="badge">{d.products.length} products</span>
        <span className="badge warn">{d.diffs.filter((x) => x.status === "pending").length} changes awaiting approval</span>
      </div>
      <Note>
        Lifecycle: Discovered → Screened → Selected → Evidence check → Expert review → Commercial onboarding → Published. Stages can be skipped with a recorded reason (B3); the publish gate cannot. &ldquo;Live&rdquo; is derived: published, every claim backed by current evidence, refreshed within 30 days, active purchase route.
      </Note>
      <p className="small muted">Open a product to edit it, add evidence, approve its profile, and try to publish.</p>
      <div className="row" style={{ gap: 12, marginBottom: 8 }}>
        <input type="search" placeholder="Filter by name, id, brand or category" value={q} onChange={(e) => setQ(e.target.value)} style={{ minWidth: 260 }} />
        <label className="row"><input type="checkbox" checked={hideSyn} onChange={(e) => setHideSyn(e.target.checked)} /> Hide synthetic</label>
        {shown.length !== d.products.length && <span className="small muted">{shown.length} of {d.products.length} shown</span>}
      </div>
      <div className="board">
        {cols.map((s) => {
          const items = shown.filter((p) => p.status === s);
          return (
            <div key={s} className="col">
              <h3>
                {STAGE_LABEL[s]} <span>{items.length}</span>
              </h3>
              {(all ? items : items.slice(0, PER_COLUMN)).map((p) => {
                const v = visibility(d, p);
                const g = publishGate(d, p);
                const pass = g.filter((x) => x.ok).length;
                return (
                  <div key={p.id} className="tile">
                    <Link href={`/admin/p/${p.id}`}>
                      <b>
                        {p.emoji} {p.name}
                      </b>
                    </Link>
                    <div className="small muted">
                      {brandOf(d, p.brandId).name} · {inr(p.price)}
                    </div>
                    <div className="row" style={{ marginTop: 4 }}>
                      {p.synthetic && <span className="badge warn">Synthetic</span>}
                      {s === "published" ? <span className={"badge " + (v.visible ? "good" : "bad")}>{v.visible ? "Live" : "Hidden"}</span> : <span className="badge">Gate {pass}/{g.length}</span>}
                    </div>
                    {s === "published" && !v.visible && <div className="small" style={{ color: "var(--bad)" }}>{v.reasons.join("; ")}</div>}
                    {s === "suspended" && <div className="small muted">{p.suspendedReason}</div>}
                  </div>
                );
              })}
              {!all && items.length > PER_COLUMN && <button className="btn sm" onClick={() => setAll(true)}>Show all {items.length}</button>}
            </div>
          );
        })}
      </div>
    </>
  );
}
