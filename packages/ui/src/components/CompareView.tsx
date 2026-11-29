// The preview compared with another SmartMet Server (--compare, typically production): the same view (box, size,
// time, style) rendered there, side by side with this server's, and the pixels that differ. Comparing needs the
// same data on both: the times both servers list are offered.

import { useEffect, useRef, useState } from "react";
import type { PreviewOptionsDto } from "@smartmet-layer-editor/server/dto";
import { getBlob, getJson } from "../api";

export interface CompareViewProps {
  /** the map's request parameters (product, variant, style, time, elevation, format) without the box and size */
  params: Record<string, string>;
  bbox: string;
  width: number;
  height: number;
  /** this server's image of the view */
  localUrl: string;
  /** the comparison server's host */
  host: string;
  /** this server's times */
  times: string[];
  time: string;
  onTime: (t: string) => void;
}

/** Pixels whose colour differs by more than this (sum of |ΔR|+|ΔG|+|ΔB|+|ΔA|) count as different. */
export const DIFF_THRESHOLD = 24;

/** The difference of two RGBA images of the same size: the count of differing pixels and a picture of them. */
export function diffPixels(a: Uint8ClampedArray, b: Uint8ClampedArray, out: Uint8ClampedArray): number {
  let n = 0;
  for (let k = 0; k < a.length; k += 4) {
    const d = Math.abs(a[k]! - b[k]!) + Math.abs(a[k + 1]! - b[k + 1]!) + Math.abs(a[k + 2]! - b[k + 2]!) + Math.abs(a[k + 3]! - b[k + 3]!);
    if (d > DIFF_THRESHOLD) { out[k] = 230; out[k + 1] = 0; out[k + 2] = 200; out[k + 3] = 255; n++; }
    else { const g = 255 - Math.round((a[k + 3]! / 255) * 40); out[k] = g; out[k + 1] = g; out[k + 2] = g; out[k + 3] = 255; }
  }
  return n;
}

const load = (url: string) => new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("image")); i.src = url; });

export function CompareView({ params, bbox, width, height, localUrl, host, times, time, onTime }: CompareViewProps) {
  const [remote, setRemote] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const [their, setTheir] = useState<string[]>();
  const [showDiff, setShowDiff] = useState(false);
  const [diff, setDiff] = useState<{ url: string; share: number } | { problem: string }>();
  const made = useRef<string[]>([]);
  const keep = (u: string) => { made.current.push(u); return u; };
  useEffect(() => () => { made.current.forEach((u) => URL.revokeObjectURL(u)); made.current = []; }, []);

  // the other server's times, once per product and variant
  const optKey = JSON.stringify([params.product, params.variant]);
  useEffect(() => {
    let live = true;
    getJson<PreviewOptionsDto>("/api/preview/options", { product: params.product!, ...(params.variant ? { variant: params.variant } : {}), server: "compare" }).then((r) => {
      if (live) setTheir(r.ok ? r.value.times ?? [] : []);
    }, () => { if (live) setTheir([]); });
    return () => { live = false; };
  }, [optKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const key = JSON.stringify([params, bbox, width, height]);
  useEffect(() => {
    let live = true;
    setRemote(undefined); setProblem(undefined); setDiff(undefined);
    getBlob("/api/preview/map", { ...params, bbox, width: String(width), height: String(height), server: "compare" }).then((r) => {
      if (!live) return;
      if (r.ok) setRemote(keep(URL.createObjectURL(r.value)));
      else { const b = r.body as { error?: string; text?: string } | undefined; setProblem(b?.text || b?.error || `${host} answered ${r.status}`); }
    }, (e: unknown) => { if (live) setProblem(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!showDiff || !remote) return;
    let live = true;
    void (async () => {
      try {
        const [a, b] = await Promise.all([load(localUrl), load(remote)]);
        if (a.naturalWidth !== b.naturalWidth || a.naturalHeight !== b.naturalHeight) { if (live) setDiff({ problem: `The images differ in size: ${a.naturalWidth}×${a.naturalHeight} and ${b.naturalWidth}×${b.naturalHeight}` }); return; }
        const c = document.createElement("canvas");
        c.width = a.naturalWidth; c.height = a.naturalHeight;
        const g = c.getContext("2d");
        if (!g) throw new Error("no canvas");
        g.drawImage(a, 0, 0); const da = g.getImageData(0, 0, c.width, c.height);
        g.clearRect(0, 0, c.width, c.height); g.drawImage(b, 0, 0); const db = g.getImageData(0, 0, c.width, c.height);
        const out = g.createImageData(c.width, c.height);
        const n = diffPixels(da.data, db.data, out.data);
        g.putImageData(out, 0, 0);
        const blob = await new Promise<Blob | null>((res) => c.toBlob(res));
        if (!live || !blob) return;
        setDiff({ url: keep(URL.createObjectURL(blob)), share: n / (c.width * c.height) });
      } catch (e) { if (live) setDiff({ problem: `The difference could not be computed: ${e instanceof Error ? e.message : String(e)}` }); }
    })();
    return () => { live = false; };
  }, [showDiff, remote, localUrl]);

  const common = their ? times.filter((t) => their.includes(t)) : [];
  const hasTime = !time || !their || their.length === 0 || their.includes(time);
  return (
    <section className="compare" aria-label={`Compared with ${host}`}>
      <div className="compare-head">
        <strong>Compared with {host}</strong>
        <button aria-pressed={showDiff} disabled={!remote} title="The pixels that differ, in magenta" onClick={() => setShowDiff((d) => !d)}>Difference</button>
      </div>
      {their !== undefined && !hasTime && (
        <p className="note" role="status">
          {host} does not list {time}{common.length ? <>: {common.length} times are on both servers. <button onClick={() => onTime(common[common.length - 1]!)}>Latest common time</button></> : their.length ? `: no time is on both servers (${host} has ${their[0]} … ${their[their.length - 1]}); the data differ, so the maps differ too.` : "."}
        </p>
      )}
      <div className="compare-images">
        <figure><img src={localUrl} alt="This server's map" /><figcaption>This server</figcaption></figure>
        <figure>{remote ? <img src={remote} alt={`The map of ${host}`} /> : problem ? <pre className="error preview-error" role="alert">{problem}</pre> : <span className="zoom-wait">Rendering…</span>}<figcaption>{host}</figcaption></figure>
        {showDiff && diff && ("problem" in diff ? <p className="error">{diff.problem}</p>
          : <figure><img src={diff.url} alt="The pixels that differ" /><figcaption>{diff.share === 0 ? "Identical" : `${(diff.share * 100).toFixed(diff.share < 0.001 ? 3 : 1)} % of the pixels differ`}</figcaption></figure>)}
      </div>
    </section>
  );
}
