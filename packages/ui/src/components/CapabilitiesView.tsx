// The Capabilities tab of a WMS preview: the layer as the server's GetCapabilities advertises it (what clients and
// catalogues show), the checks of it, and the product's title, abstract and keywords, editable in place.

import { useEffect, useRef, useState } from "react";
import type { JsonValue } from "@smartmet-layer-editor/core";
import type { PreviewCapabilitiesDto } from "@smartmet-layer-editor/server/dto";
import { getJson } from "../api";

export interface CapsMetaEditor {
  /** saves a product key (undefined removes it) */
  onSet?: (key: "title" | "abstract" | "keyword", value: JsonValue | undefined) => Promise<void>;
  /** why the metadata cannot be edited here, if so */
  readOnly?: string;
}

const LEVEL = { error: "Error", warning: "Warning", note: "Note" } as const;
const fmtGeo = (g: [number, number, number, number]) => `${g[0].toFixed(2)}°…${g[2].toFixed(2)}° E, ${g[1].toFixed(2)}°…${g[3].toFixed(2)}° N`;

export function CapabilitiesView({ product, variant, tick, paused, meta }: { product: string; variant?: string; tick: number; paused: boolean; meta?: CapsMetaEditor }) {
  const [caps, setCaps] = useState<PreviewCapabilitiesDto>();
  const [problem, setProblem] = useState<string>();
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (paused) return;
    let live = true;
    getJson<PreviewCapabilitiesDto>("/api/preview/capabilities", { product, ...(variant ? { variant } : {}) }).then((r) => {
      if (!live) return;
      if (r.ok) { setCaps(r.value); setProblem(undefined); }
      else { setCaps(undefined); const b = r.body as { error?: string; text?: string } | undefined; setProblem(b?.text || b?.error || `The server answered ${r.status}`); }
    }, (e: unknown) => { if (live) setProblem(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [product, variant, tick, paused, again]);

  if (problem) return <pre className="error preview-error" role="alert">{problem}</pre>;
  if (!caps) return <p className="note">Reading GetCapabilities…</p>;
  const l = caps.layer;
  const save = async (key: "title" | "abstract" | "keyword", v: JsonValue | undefined) => {
    await meta?.onSet?.(key, v);
    // the server reads the saved file ~30 s later: ask again then
    setTimeout(() => setAgain((n) => n + 1), 35_000);
  };
  return (
    <div className="caps">
      {!caps.listed && <p className="note" role="status">{caps.note}</p>}
      {caps.checks.length > 0 ? (
        <ul className="caps-checks" aria-label="Checks of the capabilities">
          {caps.checks.map((c, i) => <li key={i} className={`caps-${c.level}`}><strong>{LEVEL[c.level]}:</strong> {c.text}</li>)}
        </ul>
      ) : caps.listed && <p className="note">No remarks: the layer is described, offered in the web CRS and has legends.</p>}

      <h4>The product file</h4>
      <MetaFields product={caps.product} meta={meta} save={save} />

      {l && <>
        <h4>As the server advertises it</h4>
        <dl className="caps-list">
          <dt>Name</dt><dd><code>{l.name}</code></dd>
          <dt>Title</dt><dd>{l.title ?? <em>none</em>}</dd>
          <dt>Abstract</dt><dd>{l.abstract ?? <em>none</em>}</dd>
          <dt>Keywords</dt><dd>{l.keywords.length ? l.keywords.join(", ") : <em>none</em>}</dd>
          <dt title="Whether GetFeatureInfo answers for the layer">Queryable</dt><dd>{l.queryable ? "yes" : "no"}</dd>
          <dt title="EX_GeographicBoundingBox: the area clients zoom to">Area</dt><dd>{l.geographic ? fmtGeo(l.geographic) : <em>none</em>}</dd>
          <dt title="The coordinate systems GetMap accepts">CRS</dt>
          <dd><details><summary>{l.crs.length} systems{l.crs.includes("EPSG:3857") ? ", EPSG:3857 among them" : ""}</summary>{l.crs.join(", ")}</details></dd>
        </dl>
        {l.dimensions.length > 0 && (
          <table className="caps-table" aria-label="Dimensions">
            <thead><tr><th>Dimension</th><th>Units</th><th>Values</th><th>First</th><th>Last</th><th>Default</th></tr></thead>
            <tbody>{l.dimensions.map((d) => (
              <tr key={d.name}><td>{d.name}</td><td>{d.units ?? ""}</td><td>{d.count >= 1000 ? "≥ 1000" : d.count}</td><td>{d.first ?? ""}</td><td>{d.last ?? ""}</td><td>{d.default ?? ""}</td></tr>
            ))}</tbody>
          </table>
        )}
        <table className="caps-table" aria-label="Styles">
          <thead><tr><th>Style</th><th>Title</th><th>Abstract</th><th>Legend</th></tr></thead>
          <tbody>{l.styles.map((s) => (
            <tr key={s.name}><td><code>{s.name}</code></td><td>{s.title ?? <em>none</em>}</td><td>{s.abstract ?? ""}</td>
              <td>{s.legend ? `${s.legend.width ?? "?"} × ${s.legend.height ?? "?"}` : <em>none</em>}</td></tr>
          ))}</tbody>
        </table>
      </>}
    </div>
  );
}

function MetaFields({ product, meta, save }: { product: PreviewCapabilitiesDto["product"]; meta: CapsMetaEditor | undefined; save: (k: "title" | "abstract" | "keyword", v: JsonValue | undefined) => Promise<void> }) {
  const editable = meta?.onSet !== undefined && meta.readOnly === undefined;
  const [title, setTitle] = useState(product.title ?? "");
  const [abstract, setAbstract] = useState(product.abstract ?? "");
  const [keywords, setKeywords] = useState((product.keywords ?? []).join(", "));
  // what each field last saved (or the file has): leaving a field twice before the reload saves once
  const saved = useRef<Record<string, string>>({});
  useEffect(() => {
    setTitle(product.title ?? ""); setAbstract(product.abstract ?? ""); setKeywords((product.keywords ?? []).join(", "));
    saved.current = { title: product.title ?? "", abstract: product.abstract ?? "", keyword: (product.keywords ?? []).join(", ") };
  }, [product]);
  const commit = (key: "title" | "abstract" | "keyword", text: string) => {
    const t = text.trim();
    const list = t.split(",").map((k) => k.trim()).filter((k) => k !== "");
    const norm = key === "keyword" ? list.join(", ") : t;
    if (norm === saved.current[key]) return;
    saved.current[key] = norm;
    void save(key, key === "keyword" ? (list.length ? list : undefined) : t === "" ? undefined : t);
  };
  return (
    <div className="caps-meta">
      {meta?.readOnly && <p className="note">{meta.readOnly}</p>}
      {product.hidden && <p className="note">hidden: true: the server leaves the product out of GetCapabilities.</p>}
      <label>Title <input aria-label="Title" value={title} disabled={!editable} onChange={(e) => setTitle(e.target.value)}
        onBlur={() => commit("title", title)} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} /></label>
      <label>Abstract <textarea aria-label="Abstract" rows={2} value={abstract} disabled={!editable} onChange={(e) => setAbstract(e.target.value)}
        onBlur={() => commit("abstract", abstract)} /></label>
      <label title="Separated by commas">Keywords <input aria-label="Keywords" value={keywords} disabled={!editable} placeholder="temperature, forecast"
        onChange={(e) => setKeywords(e.target.value)} onBlur={() => commit("keyword", keywords)}
        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} /></label>
    </div>
  );
}
