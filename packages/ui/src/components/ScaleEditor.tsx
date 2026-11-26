// The colour scale editor (spec §4.5): the bands of an isoband / isoline layer with editable limits, qids,
// classes and colours, a to-scale colour bar, and the scale operations. Operations run on the server
// (POST /api/scale/op), cell edits are plain /api/edit batches on the band's own file; each is one undo
// step. A shared file (CSS or bands used by other products) asks first; with a variant selected, every
// edit asks for its scope.
import { useEffect, useMemo, useRef, useState } from "react";
import { addQid, setVariantValue, suggestQid, variantOverrideKey, type JsonEdit, type JsonPath, type JsonValue } from "@smartmet-layer-editor/core";
import type { ProductDto, ProductEntry, ScaleBandDto, ScaleDto, ScaleOp, ScaleTarget, SearchDto, OutlineDto } from "@smartmet-layer-editor/server/dto";
import { api, ApiError, fetchScale } from "../api";
import { saveBatch, scaleOp, type SaveOutcome } from "../edit/session";
import type { ScopePlan } from "../edit/variant-scope";
import { formatRoute } from "../route";
import { ColourBar } from "./ColourBar";
import { useHelpTopic } from "../help/Help";
import { IssueList } from "./IssueList";
import type { Change } from "./ProductView";
import { ScaleChecks } from "./ScaleChecks";
import { ScopeDialog } from "./ScopeDialog";
import { UsageDialog } from "./UsageDialog";

/** The selected variant of a product with variants: edits ask whether they are for all variants. */
export interface VariantContext {
  /** index in the product's `variants` array */
  index: number;
  name: string;
  productFile: string;
  productText: string;
  productHash: string;
  /** every qid of the product (a qid added for an override must be new) */
  qids: Set<string>;
  /** the scale layer's qid, if it has one */
  layerQid?: string;
  /** the layer's path in the product file when it is written there (a qid can be added to it) */
  layerPath?: JsonPath;
}

type Action = {
  label: string;
  /** files the action may write (asked about when shared) */
  files: string[];
  /** the setting's path below the layer and its new value, when a variant could override it */
  variant?: { rel: JsonPath; value: JsonValue };
} & ({ kind: "op"; op: ScaleOp; args: Record<string, unknown> } | { kind: "edit"; file: string; json: JsonEdit[] });

type Tool = "split" | "insert" | "shift" | "rename" | "palette" | "copy";
type Message = { kind: "error" | "note"; text: string };

const num = (s: string): number | undefined => {
  const t = s.trim();
  if (t === "") return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : NaN;
};
const show = (n: number | undefined) => (n === undefined ? "" : String(n));

/** The colour text for a swatch and an alpha: hex when opaque, else rgba(). */
export function colourText(hex: string, alpha: number): string {
  if (!(alpha < 1)) return hex;
  const v = (i: number) => parseInt(hex.slice(i, i + 2), 16);
  return `rgba(${v(1)},${v(3)},${v(5)},${Number(alpha.toFixed(3))})`;
}

/** An input that reports its value when it loses focus or on Enter, if it changed. */
function Cell({ value, onCommit, label, disabled, size = 8 }: { value: string; onCommit: (v: string) => void; label: string; disabled?: boolean; size?: number }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => { if (v !== value) onCommit(v); };
  return <input aria-label={label} value={v} size={size} disabled={disabled} onChange={(e) => setV(e.target.value)} onBlur={commit}
    onKeyDown={(e) => { if (e.key === "Enter") commit(); else if (e.key === "Escape") setV(value); }} />;
}

/** A colour input that reports on the native change event (the picker closed), not on every input. */
function ColourInput({ value, label, disabled, onCommit, resetKey }: { value: string; label: string; disabled?: boolean; onCommit: (hex: string) => void; resetKey?: number }) {
  const ref = useRef<HTMLInputElement>(null);
  const commit = useRef(onCommit);
  commit.current = onCommit;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const on = () => { if (el.value !== value) commit.current(el.value); };
    el.addEventListener("change", on);
    return () => el.removeEventListener("change", on);
  }, [value]);
  // resetKey changes when the colour was not applied (refused op, cancelled dialog): show the band's colour again
  useEffect(() => { if (ref.current) ref.current.value = value; }, [value, resetKey]);
  return <input ref={ref} type="color" aria-label={label} defaultValue={value} disabled={disabled} />;
}

/** Picks another scale to copy colours from: a search for products and files, then a scale layer of the product. */
function ScalePicker({ onPick, onCancel }: { onPick: (t: ScaleTarget, label: string) => void; onCancel: () => void }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<SearchDto["hits"]>([]);
  const [product, setProduct] = useState<{ file: string; layers: { node: OutlineDto; variant: number; name?: string }[] }>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!q.trim()) { setHits([]); return; }
    let live = true;
    const t = setTimeout(() => {
      api<SearchDto>("/api/search", { q: q.trim(), limit: "30" }).then((r) => { if (live) setHits(r.hits.filter((h) => h.file && h.kind !== "customer")); },
        (e: unknown) => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    }, 200);
    return () => { live = false; clearTimeout(t); };
  }, [q]);
  const openProduct = (file: string) => {
    setError(undefined);
    api<ProductDto>("/api/product", { file }).then((d) => {
      const out: { node: OutlineDto; variant: number; name?: string }[] = [];
      const walk = (n: OutlineDto, variant: number, name?: string) => {
        if (n.layerType === "isoband" || n.layerType === "isoline") out.push({ node: n, variant, ...(name ? { name } : {}) });
        n.children.forEach((c) => walk(c, variant, name));
      };
      for (const l of d.layers) l.outline.forEach((n) => walk(n, l.index, d.hasVariants ? l.name : undefined));
      if (out.length === 0) setError(`${file} has no isoband or isoline layers`);
      setProduct({ file, layers: out });
    }, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };
  return (
    <div className="scale-picker">
      <input type="search" aria-label="Search scales" placeholder="Search products and layer files" value={q} onChange={(e) => { setQ(e.target.value); setProduct(undefined); }} />
      <button onClick={onCancel}>Cancel</button>
      {error && <p className="error" role="alert">{error}</p>}
      {product ? (
        <ul className="picker-list">{product.layers.map((l, i) => (
          <li key={i}><button onClick={() => onPick({ product: product.file, layer: l.node.path, variant: l.variant }, `${product.file} ${l.node.qid ?? l.node.layerType}`)}>
            {l.node.layerType} {l.node.qid ?? ""} {l.node.parameter ?? ""}{l.name ? ` (${l.name})` : ""}</button></li>
        ))}</ul>
      ) : (
        <ul className="picker-list">{hits.map((h, i) => (
          <li key={i}><button onClick={() => h.kind === "product" ? openProduct(h.file!) : onPick({ file: h.file! }, h.file!)}>
            {h.label} <span className="note">{h.file}</span></button></li>
        ))}</ul>
      )}
    </div>
  );
}

export function ScaleEditor({ target, change, onClose, variant }: { target: ScaleTarget; change: Change; onClose?: () => void; variant?: VariantContext }) {
  useHelpTopic("scale-editor");
  const [dto, setDto] = useState<ScaleDto>();
  const [problem, setProblem] = useState<string>();
  const [context, setContext] = useState<string>(); // file target: the product giving the CSS
  const [contexts, setContexts] = useState<ScaleDto["contexts"]>(); // …and the products to choose from
  const [sel, setSel] = useState<number>();
  const [tool, setTool] = useState<Tool>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>();
  const [acked, setAcked] = useState<Set<string>>(new Set());
  const [usage, setUsage] = useState<{ file: string; users: ProductEntry[]; action: Action }>();
  const [scope, setScope] = useState<Action>();
  const [resetN, setResetN] = useState(0);
  const resetColours = () => setResetN((n) => n + 1);
  const seq = useRef(0);

  const key = JSON.stringify(target);
  const effective = useMemo<ScaleTarget>(() => "file" in target && context ? { file: target.file, product: context } : target, [key, context]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = () => {
    const n = ++seq.current;
    return fetchScale(effective).then((d) => { if (n === seq.current) { setDto(d); setProblem(undefined); if (d.contexts && !("file" in effective && effective.product)) setContexts(d.contexts); } },
      (e: unknown) => { if (n === seq.current) { setDto(undefined); setProblem(e instanceof ApiError && e.status === 404 ? "No colour scale here" : e instanceof Error ? e.message : String(e)); } });
  };
  useEffect(() => { setDto(undefined); setSel(undefined); setTool(undefined); setMessage(undefined); void load(); return () => { seq.current++; }; }, [JSON.stringify(effective)]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setContext(undefined); setContexts(undefined); setAcked(new Set()); }, [key]);
  const lastSeq = useRef(change.seq);
  useEffect(() => {
    if (change.seq === lastSeq.current) return;
    lastSeq.current = change.seq;
    if (!dto || !change.files || change.files.some((f) => f in dto.hashes)) void load();
  }, [change]); // eslint-disable-line react-hooks/exhaustive-deps

  if (problem) return <div className="scale-editor"><p className="error" role="alert">{problem}</p>{onClose && <button onClick={onClose}>Close</button>}</div>;
  if (!dto) return <div className="scale-editor"><p className="note">Loading scale…</p></div>;

  const iso = dto.kind === "isoband";
  const prop = iso ? "fill" : "stroke";
  const sourceOf = (b: ScaleBandDto) => (iso ? b.colourSource : b.strokeSource);
  const bandFiles = [...new Set(dto.bands.map((b) => b.source.file))];
  const structural = [...bandFiles, ...(dto.cssFile && dto.bands.some((b) => b.className) ? [dto.cssFile] : [])];
  const colourFiles = (bands: ScaleBandDto[]) => [...new Set(bands.map((b) => sourceOf(b) === "css" && dto.cssFile ? dto.cssFile : b.source.file))];
  const locked = dto.readOnly !== undefined || busy;

  const outcome = (out: SaveOutcome, label: string) => {
    if (out.kind === "saved") setMessage({ kind: "note", text: `${label} (undo in History)` });
    else if (out.kind === "conflict") setMessage({ kind: "error", text: `${out.conflict.file} changed on disk; the scale was reloaded, try again` });
    else setMessage({ kind: "error", text: out.kind === "refused" ? out.reason : out.message });
    if (out.kind === "saved" || out.kind === "conflict") void load();
    if (out.kind !== "saved") resetColours();
  };

  const send = async (a: Action) => {
    if (a.kind === "edit" && dto.hashes[a.file] === undefined) {
      // Never send an empty baseHash: the file's state is unknown, so reload and let the user try again.
      setMessage({ kind: "error", text: `${a.file} is not known to the scale as loaded; the scale was reloaded, try again` });
      resetColours();
      void load();
      return;
    }
    setBusy(true); setMessage(undefined);
    try {
      const out = a.kind === "op"
        ? await scaleOp({ target: "file" in effective && dto.product ? { file: effective.file, product: dto.product } : effective, op: a.op, args: a.args, baseHashes: dto.hashes, label: a.label })
        : await saveBatch({ edits: [{ file: a.file, baseHash: dto.hashes[a.file]!, json: a.json }], label: a.label });
      outcome(out, a.label);
    } finally { setBusy(false); }
  };

  /** Asks about shared files and the variant scope, then sends. */
  const perform = (a: Action, ack = acked, scoped = false) => {
    setTool(undefined);
    const shared = a.files.find((f) => !ack.has(f) && (dto.usedBy?.[f]?.length ?? 0) > 1);
    if (shared) { setUsage({ file: shared, users: dto.usedBy![shared], action: a }); return; }
    if (variant && a.variant && !scoped) { setScope(a); return; }
    void send(a);
  };

  const scopePlan = (a: Action) => (qid?: string): ScopePlan => {
    if (!variant) return { ok: false, reason: "No variant" };
    if (!a.variant) return { ok: false, reason: "bands and CSS rules cannot be overridden by a variant (an override cannot address array elements)" };
    const extra: JsonEdit[] = [];
    let q = variant.layerQid;
    if (q === undefined) {
      if (!variant.layerPath) return { ok: false, reason: "the layer has no qid and is not written in the product file; add a qid where it is written" };
      if (qid === undefined) return { ok: false, needsQid: { layer: variant.layerPath, suggest: suggestQid({ layer_type: dto.kind === "isoband" ? "isoband" : "isoline" }, variant.qids) } };
      const r = addQid(variant.productText, variant.layerPath, qid);
      if (!r.ok) return { ok: false, reason: r.reason };
      extra.push(...r.edits);
      q = qid;
    }
    let k: string;
    try { k = variantOverrideKey(q, a.variant.rel); } catch (e) { return { ok: false, reason: e instanceof Error ? e.message : String(e) }; }
    const r = setVariantValue(variant.productText, variant.index, k, a.variant.value);
    return r.ok ? { ok: true, edits: [...extra, ...r.edits] } : { ok: false, reason: r.reason };
  };

  const op = (o: ScaleOp, args: Record<string, unknown>, label: string, files = structural) => perform({ kind: "op", op: o, args, label, files });
  const edit = (file: string, json: JsonEdit[], label: string) => perform({ kind: "edit", file, json, label, files: [file] });

  const setLimit = (i: number, which: "lo" | "hi" | "value", text: string) => {
    const b = dto.bands[i];
    const v = num(text);
    if (v === undefined && which === "value") { setMessage({ kind: "error", text: "A value is required" }); return; }
    if (Number.isNaN(v)) { setMessage({ kind: "error", text: `Not a number: ${text}` }); return; }
    const k = which === "lo" ? "lolimit" : which === "hi" ? "hilimit" : "value";
    edit(b.source.file, [v === undefined ? { op: "remove", path: [...b.path, k] } : { op: "set", path: [...b.path, k], value: v }], `Set ${k} of band ${i + 1}`);
  };
  const setQid = (i: number, text: string) => {
    const b = dto.bands[i];
    const t = text.trim();
    edit(b.source.file, [t === "" ? { op: "remove", path: [...b.path, "qid"] } : { op: "set", path: [...b.path, "qid"], value: t }], `Set qid of band ${i + 1}`);
  };
  const setClass = (i: number, text: string) => {
    const b = dto.bands[i];
    const t = text.trim();
    if (b.attributesIncluded) { setMessage({ kind: "error", text: `The attributes of band ${i + 1} come from an include; edit that file` }); return; }
    if (t === "" && !b.hasAttributes) return;
    const json: JsonEdit[] = t === "" ? [{ op: "remove", path: [...b.path, "attributes", "class"] }]
      : b.hasAttributes ? [{ op: "set", path: [...b.path, "attributes", "class"], value: t }] : [{ op: "set", path: [...b.path, "attributes"], value: { class: t } }];
    edit(b.source.file, json, `Set class of band ${i + 1}`);
  };
  const setColour = (i: number, hex: string, alpha: number) => {
    if (!(alpha >= 0 && alpha <= 1)) { setMessage({ kind: "error", text: "Alpha must be between 0 and 1" }); return; }
    op("colour", { index: i, colour: colourText(hex, alpha), which: prop }, `Set colour of band ${i + 1}`, colourFiles([dto.bands[i]]));
  };
  const setWidth = (i: number, text: string) => {
    const b = dto.bands[i];
    const files = b.strokeWidthSource === "css" && dto.cssFile ? [dto.cssFile] : [b.source.file];
    op("strokeWidth", { index: i, value: text.trim() }, `Set stroke-width of ${iso ? "band" : "isoline"} ${i + 1}`, files);
  };
  const setGen = (k: string, text: string) => {
    const v = num(text);
    if (v === undefined || Number.isNaN(v)) { setMessage({ kind: "error", text: `Not a number: ${text}` }); return; }
    const file = dto.generatorSource?.file ?? dto.layerSource.file;
    perform({ kind: "op", op: "generator", args: { key: k, value: v }, label: `Set ${k} to ${v}`, files: [file], variant: { rel: ["isolines", k], value: v } });
  };

  const fileLink = (f: string, line?: number) => <a href={formatRoute({ view: "file", file: f, ...(line === undefined ? {} : { line }) })}>{f}{line === undefined ? "" : `:${line}`}</a>;
  const refBands = dto.bands.map((b, i) => ({ b, i })).filter((r) => r.b.source.via === "ref");
  const cssChoices = contexts && new Set(contexts.map((c) => c.cssFile ?? "")).size > 1 ? contexts : undefined;

  return (
    <div className="scale-editor">
      <header className="scale-head">
        <h3>{dto.kind === "isoline-generator" ? "Generated isolines" : `${iso ? "Isoband" : "Isoline"} scale`} — {dto.bands.length} {iso ? "bands" : "isolines"}</h3>
        <span className="note">layer {fileLink(dto.layerSource.file, dto.layerSource.line)}{dto.cssFile ? <>, CSS {fileLink(dto.cssFile)}</> : dto.css ? <>, CSS {dto.css} (not found)</> : null}</span>
        {cssChoices && (
          <label className="note">CSS as in <select aria-label="CSS context" value={dto.product ?? ""} onChange={(e) => setContext(e.target.value)}>
            {cssChoices.map((c) => <option key={c.product} value={c.product}>{c.name} ({c.cssFile ?? "no CSS"})</option>)}
          </select></label>
        )}
        {onClose && <button onClick={onClose}>Close scale</button>}
      </header>
      {dto.readOnly && <p className="note" role="status">{dto.readOnly}</p>}
      {variant && dto.kind !== "isoline-generator" && (
        <p className="note variant-note">Variant {variant.name} is selected: band and CSS edits apply to all variants (a variant cannot override array elements)</p>
      )}
      {(dto.copiedFrom || refBands.length > 0) && (
        <p className="note ref-copy-note" role="note">
          {dto.copiedFrom
            ? <>These {iso ? "bands" : "isolines"} are copied by ref: from {fileLink(dto.copiedFrom.file, dto.copiedFrom.line)}; editing them changes the original there, and every copy of it.</>
            : <>{refBands.length === 1 ? `Band ${refBands[0].i + 1} is` : `Bands ${refBands.map((r) => r.i + 1).join(", ")} are`} copied by ref: from{" "}
                {refBands.map((r, k) => <span key={r.i}>{k > 0 ? ", " : ""}{fileLink(r.b.source.file, r.b.source.line)}</span>)}; editing {refBands.length === 1 ? "it" : "them"} changes the original, and every copy of it.</>}
        </p>
      )}
      {dto.contextsTruncated !== undefined && <p className="note">{dto.contextsTruncated} products use this file; the CSS choice lists the first {contexts?.length ?? dto.contexts?.length ?? 0}</p>}
      {message && <p className={message.kind === "error" ? "error" : "note"} role={message.kind === "error" ? "alert" : "status"}>{message.text}</p>}

      {dto.kind === "isoline-generator" ? (
        <div className="generator">
          {["startvalue", "endvalue", "interval"].map((k) => (
            <label key={k}>{k} <Cell label={k} value={show(typeof dto.generator?.[k] === "number" ? dto.generator[k] as number : undefined)} disabled={locked} onCommit={(v) => setGen(k, v)} /></label>
          ))}
        </div>
      ) : (
        <>
          <div className="scale-toolbar" role="toolbar" aria-label="Scale operations">
            <button disabled={locked || !iso || sel === undefined} onClick={() => setTool("split")} title={sel === undefined ? "Select a band first" : undefined}>Split…</button>
            <button disabled={locked || !iso || sel === undefined || sel >= dto.bands.length - 1}
              onClick={() => op("merge", { index: sel }, `Merge bands ${sel! + 1} and ${sel! + 2}`)}>Merge with next</button>
            <button disabled={locked} onClick={() => setTool("insert")}>Insert…</button>
            <button disabled={locked} onClick={() => setTool("shift")}>Shift…</button>
            <button disabled={locked} onClick={() => setTool("rename")}>Regenerate names…</button>
            <button disabled={locked} onClick={() => setTool("palette")}>Apply palette…</button>
            <button disabled={locked} onClick={() => setTool("copy")}>Copy palette from…</button>
          </div>
          {tool && <ToolForm tool={tool} dto={dto} sel={sel} onCancel={() => setTool(undefined)} run={(o, args, label, files) => op(o, args, label, files ?? structural)} colourFiles={colourFiles(dto.bands)} />}
          <ScaleChecks dto={dto} sel={sel} locked={locked} op={(o, args, label, files) => op(o, args, label, files ?? structural)} structural={structural}
            colourFiles={colourFiles(dto.bands)} {...("layer" in effective ? { usageTarget: effective } : {})} />
          <div className="scale-body">
            <table className="bands">
              <thead><tr><th>#</th>{iso ? <><th>lolimit</th><th>hilimit</th></> : <th>value</th>}<th>qid</th><th>class</th><th>{prop}</th><th>alpha</th>{!iso && <th>stroke-width</th>}<th>source</th></tr></thead>
              <tbody>{dto.bands.map((b, i) => {
                const c = iso ? b.fill : b.stroke;
                const hex = c?.hex ?? "#000000";
                const alpha = c?.alpha ?? 1;
                return (
                  <tr key={i} className={sel === i ? "selected" : undefined} onClick={() => setSel(i)} aria-selected={sel === i}>
                    <td>{i + 1}</td>
                    {iso && b.point ? <td colSpan={2}><Cell label={`value ${i + 1}`} value={show(b.value)} disabled={locked} onCommit={(v) => setLimit(i, "value", v)} /><span className="note"> value</span></td>
                    : iso ? <>
                      <td><Cell label={`lolimit ${i + 1}`} value={show(b.lo)} disabled={locked} onCommit={(v) => setLimit(i, "lo", v)} /></td>
                      <td><Cell label={`hilimit ${i + 1}`} value={show(b.hi)} disabled={locked} onCommit={(v) => setLimit(i, "hi", v)} /></td>
                    </> : <td><Cell label={`value ${i + 1}`} value={show(b.value)} disabled={locked} onCommit={(v) => setLimit(i, "value", v)} /></td>}
                    <td><Cell label={`qid ${i + 1}`} value={b.qid ?? ""} size={16} disabled={locked} onCommit={(v) => setQid(i, v)} />{b.autoQid && <span className="note" title={`autoqid ${dto.autoqid}`}> auto</span>}</td>
                    <td><Cell label={`class ${i + 1}`} value={b.className ?? ""} size={16} disabled={locked || b.attributesIncluded} onCommit={(v) => setClass(i, v)} />{b.autoClass && <span className="note" title={`autoclass ${dto.autoclass}`}> auto</span>}</td>
                    <td>
                      <span className="swatch" data-testid={`swatch-${i}`} style={{ background: c?.hex ?? "transparent", opacity: alpha }} title={c?.text ?? "none"} />
                      <ColourInput resetKey={resetN} label={`colour ${i + 1}`} value={hex} disabled={locked} onCommit={(h) => setColour(i, h, alpha)} />
                      <span className="note"> {sourceOf(b)}</span>
                    </td>
                    <td><Cell label={`alpha ${i + 1}`} value={c?.kind === "rgba" ? String(alpha) : ""} size={4} disabled={locked || c?.kind !== "rgba"}
                      onCommit={(v) => { const a = num(v); if (a === undefined || Number.isNaN(a)) setMessage({ kind: "error", text: `Not a number: ${v}` }); else setColour(i, hex, a); }} /></td>
                    {!iso && <td><Cell label={`stroke-width ${i + 1}`} value={b.strokeWidth ?? ""} size={4} disabled={locked} onCommit={(v) => setWidth(i, v)} />
                      <span className="note"> {b.strokeWidthSource}</span></td>}
                    <td>{fileLink(b.source.file, b.source.line)}</td>
                  </tr>
                );
              })}</tbody>
            </table>
            <ColourBar scale={dto} selected={sel} onPick={setSel} />
          </div>
        </>
      )}
      <IssueList issues={dto.issues} productFile={dto.product ?? dto.layerSource.file} />

      {usage && (
        <UsageDialog file={usage.file} usedBy={usage.users}
          onEditShared={() => { const next = new Set(acked).add(usage.file); setAcked(next); const a = usage.action; setUsage(undefined); perform(a, next); }}
          onPrivateCopy={() => undefined}
          onCancel={() => { setUsage(undefined); resetColours(); }} />
      )}
      {scope && variant && (
        <ScopeDialog variant={variant.name} plan={scopePlan(scope)}
          onAll={() => { const a = scope; setScope(undefined); perform(a, acked, true); }}
          onVariant={(json) => {
            const a = scope; setScope(undefined);
            setBusy(true); setMessage(undefined);
            void saveBatch({ edits: [{ file: variant.productFile, baseHash: variant.productHash, json }], label: `${a.label} (variant ${variant.name})` })
              .then((out) => outcome(out, a.label)).finally(() => setBusy(false));
          }}
          onCancel={() => { setScope(undefined); resetColours(); }} />
      )}
    </div>
  );
}

/** The parameter form of one toolbar operation. */
function ToolForm({ tool, dto, sel, onCancel, run, colourFiles }: {
  tool: Tool; dto: ScaleDto; sel?: number; onCancel: () => void;
  run: (op: ScaleOp, args: Record<string, unknown>, label: string, files?: string[]) => void; colourFiles: string[];
}) {
  const iso = dto.kind === "isoband";
  const n = dto.bands.length;
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [from, setFrom] = useState("1");
  const [to, setTo] = useState(String(n));
  const [colour, setColour] = useState("#808080");
  const [qidPat, setQidPat] = useState(dto.pattern?.qid ?? dto.autoqid ?? "");
  const [classPat, setClassPat] = useState(dto.pattern?.className ?? dto.autoclass ?? "");
  const [stops, setStops] = useState(["#0000ff", "#ff0000"]);
  const [error, setError] = useState<string>();
  /** from/to as band indices, `to` exclusive */
  const range = (): { from: number; to: number } | undefined => {
    const f = Number(from), t = Number(to);
    if (!Number.isInteger(f) || !Number.isInteger(t) || f < 1 || t > n || f > t) { setError(`Bands must be 1…${n}`); return undefined; }
    return { from: f - 1, to: t };
  };
  const number = (s: string, what: string, optional = false): number | undefined | null => {
    const v = num(s);
    if (v === undefined && optional) return undefined;
    if (v === undefined || Number.isNaN(v)) { setError(`${what} must be a number`); return null; }
    return v;
  };
  const rangeInputs = (
    <span> bands <input aria-label="From band" size={3} value={from} onChange={(e) => setFrom(e.target.value)} /> to <input aria-label="To band" size={3} value={to} onChange={(e) => setTo(e.target.value)} /></span>
  );
  let body: React.ReactNode;
  let submit: () => void;
  switch (tool) {
    case "split":
      body = <label>Split band {sel! + 1} at <input aria-label="Split value" value={a} autoFocus onChange={(e) => setA(e.target.value)} /></label>;
      submit = () => { const v = number(a, "The value"); if (v != null) run("split", { index: sel, at: v }, `Split band ${sel! + 1} at ${v}`); };
      break;
    case "insert":
      body = <>{iso ? <><label>lolimit <input aria-label="New lolimit" size={6} value={a} onChange={(e) => setA(e.target.value)} /></label>
        <label> hilimit <input aria-label="New hilimit" size={6} value={b} onChange={(e) => setB(e.target.value)} /></label></>
        : <label>value <input aria-label="New value" size={6} value={a} onChange={(e) => setA(e.target.value)} /></label>}
        <label> colour <input type="color" aria-label="New colour" value={colour} onChange={(e) => setColour(e.target.value)} /></label>
        <span className="note"> {sel === undefined ? "appended" : `before band ${sel + 1}`}</span></>;
      submit = () => {
        const lo = number(a, iso ? "lolimit" : "value", iso);
        const hi = iso ? number(b, "hilimit", true) : undefined;
        if (lo === null || hi === null) return;
        const index = sel ?? n;
        run("insert", { index, ...(iso ? { ...(lo !== undefined ? { lo } : {}), ...(hi !== undefined ? { hi } : {}) } : { value: lo }), colour }, `Insert band at ${index + 1}`);
      };
      break;
    case "shift":
      body = <><label>Shift by <input aria-label="Shift delta" size={6} value={a} autoFocus onChange={(e) => setA(e.target.value)} /></label>{rangeInputs}</>;
      submit = () => { const d = number(a, "The shift"); const r = range(); if (d != null && r) run("shift", { delta: d, ...r }, `Shift bands ${r.from + 1}–${r.to} by ${d}`); };
      break;
    case "rename":
      body = <><label>qid pattern <input aria-label="qid pattern" value={qidPat} onChange={(e) => setQidPat(e.target.value)} /></label>
        <label> class pattern <input aria-label="class pattern" value={classPat} onChange={(e) => setClassPat(e.target.value)} /></label>
        <span className="note"> {"{}"} = lolimit, {"{}"} = hilimit</span></>;
      submit = () => {
        const pattern = { ...(qidPat.trim() ? { qid: qidPat.trim() } : {}), ...(classPat.trim() ? { className: classPat.trim() } : {}) };
        if (!pattern.qid && !pattern.className) { setError("Enter a pattern"); return; }
        run("regenerate", { pattern }, "Regenerate names");
      };
      break;
    case "palette":
      body = <>{stops.map((s, i) => <input key={i} type="color" aria-label={`Stop ${i + 1}`} value={s} onChange={(e) => setStops(stops.map((x, j) => (j === i ? e.target.value : x)))} />)}
        <button disabled={stops.length >= 5} onClick={() => setStops([...stops, stops[stops.length - 1]])}>+</button>
        <button disabled={stops.length <= 2} onClick={() => setStops(stops.slice(0, -1))}>−</button>{rangeInputs}</>;
      submit = () => { const r = range(); if (r) run("palette", { stops, ...r }, `Apply palette to bands ${r.from + 1}–${r.to}`, colourFiles); };
      break;
    case "copy":
      return <ScalePicker onCancel={onCancel} onPick={(source, label) => run("copyPalette", { source }, `Copy palette from ${label}`, colourFiles)} />;
  }
  return (
    <div className="scale-tool">
      {body}
      <button onClick={() => { setError(undefined); submit(); }}>Apply</button>
      <button onClick={onCancel}>Cancel</button>
      {error && <p className="error" role="alert">{error}</p>}
    </div>
  );
}
