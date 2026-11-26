// The press catalogue: ready-made components (tables, maps, texts) of the customer, one click to insert.

import { CATALOG_GROUPS, catalogue, type CatalogContext, type CatalogItem } from "@smartmet-layer-editor/core";
import type { PressBlocksDto } from "@smartmet-layer-editor/server/dto";
import { useEffect, useMemo, useState } from "react";
import { useHelpTopic } from "../help/Help";

/** The catalogue context of a customer's press blocks. */
export const catalogContext = (b: PressBlocksDto): CatalogContext => ({
  areas: b.areas, symbolSets: b.symbolSets, isobands: b.isobands, shapes: b.shapes,
  superblocks: b.superblocks.map((s) => ({ name: s.name, ...(s.title ? { title: s.title } : {}), ...(s.problem ? { problem: s.problem } : {}) })),
});

/** A small drawing of what the component looks like on the page. */
function Sketch({ item }: { item: CatalogItem }) {
  const [w, h] = item.size;
  const k = Math.min(110 / w, 70 / h), sw = w * k, sh = h * k;
  const body = (() => {
    switch (item.sketch) {
      case "table": {
        const rows = 8, rh = (sh - 10) / rows;
        return <>
          <rect x={0} y={0} width={sw * 0.45} height={4} className="sk-title" />
          {Array.from({ length: rows }, (_, i) => <rect key={i} x={0} y={8 + i * rh} width={sw} height={rh * 0.8} className={i % 2 === 0 ? "sk-stripe" : "sk-row"} />)}
          {Array.from({ length: 3 }, (_, c) => <circle key={c} cx={sw * (0.5 + c * 0.17)} cy={8 + rh / 2} r={Math.max(1.2, rh * 0.3)} className="sk-sym" />)}
        </>;
      }
      case "map": case "maps4": {
        const one = (x: number, y: number, mw: number, mh: number, key: number) => (
          <g key={key} transform={`translate(${x},${y})`}>
            <path d={`M${mw * 0.45} 0 L${mw * 0.62} ${mh * 0.12} L${mw * 0.55} ${mh * 0.45} L${mw * 0.95} ${mh * 0.75} L${mw * 0.55} ${mh} L${mw * 0.05} ${mh * 0.9} L${mw * 0.3} ${mh * 0.45} Z`} className="sk-land" />
            <circle cx={mw * 0.45} cy={mh * 0.3} r={Math.max(1.2, mw * 0.06)} className="sk-sym" />
            <circle cx={mw * 0.5} cy={mh * 0.75} r={Math.max(1.2, mw * 0.06)} className="sk-sym" />
          </g>
        );
        return item.sketch === "map" ? one(0, 0, sw, sh, 0)
          : <>{[0, 1, 2, 3].map((i) => one((i % 2) * sw / 2, Math.floor(i / 2) * sh / 2, sw / 2 - 2, sh / 2 - 2, i))}</>;
      }
      case "text": return <>{Array.from({ length: 4 }, (_, i) => <rect key={i} x={0} y={i * 7} width={i === 3 ? sw * 0.6 : sw} height={3} className="sk-row" />)}</>;
      case "block": return <>
        <rect x={0} y={0} width={sw * 0.5} height={4} className="sk-title" />
        <rect x={0} y={9} width={sw} height={1} className="sk-title" />
        {[0, 1, 2, 3].map((c) => <rect key={c} x={c * sw / 4} y={13} width={sw / 6} height={3} className="sk-row" />)}
      </>;
    }
  })();
  return <svg className="press-catalogue-sketch" width={116} height={76} viewBox={`-3 -3 ${sw + 6} ${sh + 6}`} aria-hidden="true">{body}</svg>;
}

/** The catalogue dialog: a click on a component inserts it (as a group to edit freely) and closes the dialog. */
export function PressCatalogue({ customer, blocks, onPick, onCancel }: {
  customer: string; blocks: PressBlocksDto | string | undefined; onPick: (item: CatalogItem) => void; onCancel: () => void;
}) {
  useHelpTopic("press-catalogue");
  const items = useMemo(() => (typeof blocks === "object" ? catalogue(catalogContext(blocks)) : []), [blocks]);
  const [filter, setFilter] = useState("");
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onCancel(); } };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onCancel]);
  const f = filter.trim().toLowerCase();
  const shown = items.filter((i) => !f || `${i.title} ${i.detail}`.toLowerCase().includes(f));
  return (
    <div className="dialog-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="dialog press-catalogue" role="dialog" aria-modal="true" aria-labelledby="catalogue-title">
        <h3 id="catalogue-title">Catalogue</h3>
        <p className="note">Ready-made components of {customer}: a click inserts one after the selected layer (or on top of the page) as a group to edit freely.</p>
        <input aria-label="Filter the catalogue" placeholder="filter, e.g. eurooppa" value={filter} onChange={(e) => setFilter(e.target.value)} autoFocus />
        {typeof blocks === "string" ? <p className="error" role="alert">{blocks}</p> : blocks === undefined ? <p className="note">Loading what {customer} has…</p>
          : CATALOG_GROUPS.map((g) => {
            const list = shown.filter((i) => i.group === g.id);
            if (list.length === 0) return null;
            return (
              <section key={g.id} aria-label={g.title}>
                <h4>{g.title}</h4>
                <div className="press-catalogue-cards">
                  {list.map((i) => (
                    <button key={i.id} className="press-catalogue-card" disabled={!!i.problem} title={i.problem ?? i.detail} onClick={() => onPick(i)}>
                      <Sketch item={i} />
                      <b>{i.title}</b>
                      <span className="note">{i.problem ?? i.detail}</span>
                    </button>
                  ))}
                </div>
              </section>
            );
          })}
        <div className="dialog-buttons"><button onClick={onCancel}>Cancel</button></div>
      </div>
    </div>
  );
}
