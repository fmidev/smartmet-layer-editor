// The zoom levels of a WMS preview: the view rendered at five scales around its centre (each a factor 2 apart,
// the middle one the view itself), and per layer whether the plugin draws it at each (minresolution <= km per
// pixel < maxresolution). Clicking a cell of an editable layer moves its limit there; clicking an image goes there.

import { useEffect, useRef, useState } from "react";
import { toggleZoomLimits, visibleAt, zoomStrip, type ZoomLimits } from "@smartmet-layer-editor/core";
import { getBlob } from "../api";
import { fmtBbox, type Bbox } from "../preview/mapView";

export interface ZoomRow extends ZoomLimits {
  key: string;
  title: string;
  /** why the limits cannot be changed here (an included layer), if so */
  readOnly?: string;
}

export interface ZoomStripProps {
  /** the preview's request parameters (product, time, style, …) without the box */
  params: Record<string, string>;
  bbox: Bbox;
  /** the width in pixels the view is rendered at: each level is rendered at it too */
  width: number;
  height: number;
  /** the view's own image */
  currentUrl: string;
  rows: ZoomRow[];
  onLimits?: (key: string, limits: ZoomLimits) => void;
  onView: (bbox: Bbox) => void;
}

export const fmtRes = (r: number): string => (r >= 10 ? r.toFixed(0) : r >= 1 ? r.toFixed(1) : r.toPrecision(2));

export function ZoomStrip({ params, bbox, width, height, currentUrl, rows, onLimits, onView }: ZoomStripProps) {
  const levels = zoomStrip(bbox, width);
  const resolutions = levels.map((l) => l.resolution);
  const [images, setImages] = useState<(string | undefined)[]>([]);
  const [problem, setProblem] = useState<string>();
  const urls = useRef<string[]>([]);
  const key = JSON.stringify([params, bbox, width, height]);
  useEffect(() => {
    let live = true;
    const made: string[] = [];
    setImages(levels.map((l) => (l.current ? currentUrl : undefined)));
    setProblem(undefined);
    levels.forEach((l, i) => {
      if (l.current) return;
      getBlob("/api/preview/map", { ...params, bbox: fmtBbox(l.bbox), width: String(width), height: String(height), format: "png" }).then((r) => {
        if (!live) return;
        if (!r.ok) { setProblem(`A zoom level could not be rendered (${r.status}): ${String((r.body as { error?: string; text?: string } | undefined)?.text ?? (r.body as { error?: string } | undefined)?.error ?? "")}`); return; }
        const u = URL.createObjectURL(r.value);
        made.push(u);
        setImages((was) => { const next = [...was]; next[i] = u; return next; });
      }, (e: unknown) => { if (live) setProblem(e instanceof Error ? e.message : String(e)); });
    });
    const old = urls.current;
    urls.current = made;
    old.forEach((u) => URL.revokeObjectURL(u));
    return () => { live = false; };
  }, [key, currentUrl]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { urls.current.forEach((u) => URL.revokeObjectURL(u)); urls.current = []; }, []);

  const [refusal, setRefusal] = useState<string>();
  const toggle = (row: ZoomRow, i: number) => {
    if (!onLimits || row.readOnly) return;
    const r = toggleZoomLimits(row, resolutions, i);
    if (!r.ok) { setRefusal(r.reason); return; }
    setRefusal(undefined);
    onLimits(row.key, { ...(r.min !== undefined ? { min: r.min } : {}), ...(r.max !== undefined ? { max: r.max } : {}) });
  };
  const limited = rows.some((r) => r.min !== undefined || r.max !== undefined);

  return (
    <section className="zoom-strip" aria-label="Zoom levels">
      <div className="zoom-images">
        {levels.map((l, i) => (
          <figure key={i} className={l.current ? "zoom-level current" : "zoom-level"}>
            {images[i] ? <img src={images[i]} alt={`The map at ${fmtRes(l.resolution)} km per pixel`} title={l.current ? "The view" : "Go to this zoom level"}
              onClick={() => { if (!l.current) onView(l.bbox as Bbox); }} />
              : <span className="zoom-wait">Rendering…</span>}
            <figcaption>{fmtRes(l.resolution)} km/px{l.current ? " (view)" : ""}</figcaption>
          </figure>
        ))}
      </div>
      {problem && <p className="error" role="alert">{problem}</p>}
      {!limited && <p className="note">No layer has minresolution or maxresolution: every layer is drawn at every scale. Click a cell to hide a layer at that zoom level.</p>}
      {refusal && <p className="note" role="status">{refusal}</p>}
      <table className="zoom-table">
        <thead>
          <tr><th scope="col">Layer</th>{levels.map((l, i) => <th key={i} scope="col">{fmtRes(l.resolution)}</th>)}<th scope="col">Limits (km/px)</th></tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <th scope="row">{row.title}</th>
              {resolutions.map((r, i) => {
                const on = visibleAt(row, r);
                const what = `${row.title} at ${fmtRes(r)} km/px: ${on ? "drawn" : "hidden"}`;
                return (
                  <td key={i}>
                    <button className={on ? "zoom-cell on" : "zoom-cell"} aria-label={what} aria-pressed={on}
                      disabled={!onLimits || row.readOnly !== undefined}
                      title={row.readOnly ?? `${what}. Click to ${on ? "hide it here" : "draw it here too"}.`}
                      onClick={() => toggle(row, i)}>{on ? "●" : "·"}</button>
                  </td>
                );
              })}
              <td className="note">{row.min !== undefined ? `≥ ${row.min}` : ""}{row.min !== undefined && row.max !== undefined ? ", " : ""}{row.max !== undefined ? `< ${row.max}` : ""}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="note">The resolution is km per pixel of the request's box: for EPSG:3857, Mercator kilometres, about twice the true distance at 60° N.</p>
    </section>
  );
}
