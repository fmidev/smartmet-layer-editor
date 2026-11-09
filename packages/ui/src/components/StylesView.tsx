// The styles of a wms product (spec §4.6): each style's overrides next to the base layers they match by
// qid; an override whose qid matches no base layer is flagged. Edit opens the override in the Raw editor
// (the product file) or in its own file, at its line.
import { useEffect, useState } from "react";
import type { SourceRef, StylesDto } from "@smartmet-layer-editor/server/dto";
import { fetchStyles } from "../api";
import { formatRoute } from "../route";
import type { Change } from "./ProductView";

const ISSUE = { "style-qid-unmatched": "no base layer has this qid", "style-aborted": "skipped: the server stops applying the style at an earlier layer without layer_type" } as Record<string, string>;
const MAX = 300;

/** Where Edit goes: the product's Raw editor for its own lines, else the file view. */
export function editRoute(product: string, s: SourceRef | undefined): string {
  if (!s) return formatRoute({ view: "product", file: product, mode: "raw" });
  if (s.file === product) return formatRoute({ view: "product", file: product, mode: "raw", ...(s.line !== undefined ? { line: s.line } : {}) });
  return formatRoute({ view: "file", file: s.file, ...(s.line !== undefined ? { line: s.line } : {}) });
}

const compact = (v: unknown) => { const s = JSON.stringify(v) ?? ""; return s.length > MAX ? `${s.slice(0, MAX)}…` : s; };
const at = (s: SourceRef | undefined) => s ? `${s.file}${s.line !== undefined ? `:${s.line}` : ""}` : "";

/** onPreview: shows the style in the preview column; previewed: the style it shows. */
export function StylesView({ product, change, previewed, onPreview }: { product: string; change: Change; previewed?: string; onPreview?: (style: string) => void }) {
  const [dto, setDto] = useState<StylesDto>();
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    let live = true;
    fetchStyles(product).then((d) => { if (live) { setDto(d); setProblem(undefined); } }, (e: unknown) => { if (live) setProblem(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [product, change.seq]);
  if (problem) return <p className="error" role="alert">{problem}</p>;
  if (!dto) return <p className="note">Loading styles…</p>;
  if (dto.styles.length === 0) return <p className="note">This product has no styles.</p>;
  return (
    <div className="styles-view">
      {dto.styles.map((st, si) => (
        <section key={si} className="style">
          <h3>Style {st.name || <em>(no name)</em>}{typeof st.title === "string" ? <span className="note"> — {st.title}</span> : null}
            {onPreview && st.name !== "" && <> <button aria-pressed={previewed === st.name} aria-label={`Preview style ${st.name}`}
              onClick={() => onPreview(previewed === st.name ? "" : st.name)}>{previewed === st.name ? "Previewed" : "Preview"}</button></>}</h3>
          <table className="overrides">
            <thead><tr><th>qid / tag</th><th>override</th><th>base layer</th><th /></tr></thead>
            <tbody>{st.overrides.map((o, i) => (
              <tr key={i} className={o.issue ? `issue-row ${o.issue}` : undefined}>
                <td><code>{o.qid ?? `tag ${o.tag}`}</code>{o.issue && <span className="error" title={ISSUE[o.issue] ?? o.issue}> {o.issue === "style-qid-unmatched" ? "unmatched" : "skipped"}</span>}</td>
                <td><code className="compact-json">{compact(o.value)}</code></td>
                <td>{o.base ? <a href={o.base.source ? formatRoute({ view: "file", file: o.base.source.file, ...(o.base.source.line !== undefined ? { line: o.base.source.line } : {}) }) : undefined}>
                  {o.base.layerType ?? "layer"} {o.base.qid}</a> : o.issue ? <span className="note">{ISSUE[o.issue] ?? o.issue}</span> : <span className="note">(inserted by tag)</span>}</td>
                <td><a className="button" href={editRoute(product, o.source)} title={at(o.source)}>Edit</a></td>
              </tr>
            ))}</tbody>
          </table>
        </section>
      ))}
    </div>
  );
}
