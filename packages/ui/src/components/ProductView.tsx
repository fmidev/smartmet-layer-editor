import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { parseJsonDoc, zoomLimitEdits, type JsonEdit, type JsonValue, type ZoomLimits } from "@smartmet-layer-editor/core";
import type { ZoomRow } from "./ZoomStrip";
import type { FileDto, IncludesDto, IssueDto, OutlineDto, ProductDto } from "@smartmet-layer-editor/server/dto";
import { api, ApiError } from "../api";
import { formatRoute, type ProductMode, type Route } from "../route";
import { overriddenKeys, touchesBaseLayers, variantOnlyEdits } from "../edit/variant-scope";
import { useEdit, type EditTarget } from "../edit/useEdit";
import { onSaved, saveBatch } from "../edit/session";
import { CodeView, type Mark } from "./CodeView";
import { IssueList } from "./IssueList";
import { LayerActions, layersArrayAt, nodeLabel, valueAt, type MoveTarget, type Notice } from "./LayerActions";
import { Outline } from "./Outline";
import { PreviewHost, PreviewPanel, type PreviewRefresh } from "./PreviewPanel";
import { ScaleEditor, type VariantContext } from "./ScaleEditor";
import { ScopeDialog } from "./ScopeDialog";
import { SmoothingPanel } from "./SmoothingPanel";
import { StylesView } from "./StylesView";
import { Suggestions } from "./Suggestions";
import { VariantsTable } from "./VariantsTable";
import { WmsSettings, nodeTitle, pickedNode } from "./WmsSettings";
import { PressView } from "./PressView";
import { PressCustomiser } from "./PressCustomiser";
import { templateInfo } from "@smartmet-layer-editor/core";
import { useHelpTopic } from "../help/Help";
import { SuggestionsProvider } from "./EditorSuggestions";

export interface Change { seq: number; /** absent: anything may have changed */ files?: string[]; /** after an SSE reconnect: events may have been missed */ reconnect?: true }
type ProductRoute = Extract<Route, { view: "product" }>;

function sourceFiles(d: ProductDto): Set<string> {
  const s = new Set<string>([d.product.file]);
  const walk = (n: OutlineDto) => { s.add(n.source.file); n.children.forEach(walk); };
  for (const l of d.layers) {
    l.outline.forEach(walk);
    l.resolved?.spans.forEach((sp) => s.add(sp.source.file));
  }
  d.issues.forEach((i) => i.file && s.add(i.file));
  return s;
}

const VIA = { include: "include", ref: "ref", substitution: "substitution" } as const;
const lineOf = (starts: number[], pos: number): number => {
  let lo = 0, hi = starts.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= pos) lo = mid; else hi = mid - 1; }
  return lo + 1;
};

/** Display line (1-based) whose source line is the greatest <= line; the first one on ties. */
export function displayLineFor(sourceLines: number[], line: number): number {
  let best = -1;
  sourceLines.forEach((s, i) => { if (s <= line && (best < 0 || s > sourceLines[best])) best = i; });
  return best + 1 || 1;
}

/** The drawn layers of an outline (nested ones too, not the definitions of defs), in order. */
export function flatLayers(ns: OutlineDto[], out: OutlineDto[] = []): OutlineDto[] {
  for (const n of ns) { if (n.path.includes("defs")) continue; if (n.kind === "layer") out.push(n); flatLayers(n.children, out); }
  return out;
}

export function ProductView({ route, change, onScrolled }: { route: ProductRoute; change: Change; onScrolled?: (pos: number) => void }) {
  const file = route.file;
  const wanted: ProductMode = route.mode ?? "resolved";
  const [dto, setDto] = useState<ProductDto>();
  const [problem, setProblem] = useState<string>();
  const [scrollTo, setScrollTo] = useState<{ line?: number; pos?: number }>();
  const seq = useRef(0);
  const shown = useRef<Set<string>>(new Set());
  const loadedFor = useRef<string | undefined>(undefined);
  const [notice, setNotice] = useState<Notice>();
  const [scaleNode, setScaleNode] = useState<OutlineDto>(); // the layer whose colour scale is open
  const [smoothNode, setSmoothNode] = useState<OutlineDto>(); // the layer whose smoothing is open
  const [settingsNode, setSettingsNode] = useState<OutlineDto>(); // the layer (or view) whose settings form is open
  const [scopeAsk, setScopeAsk] = useState<{ edits: JsonEdit[]; resolve: (e: JsonEdit[] | undefined) => void }>();
  const slot = useContext(PreviewHost);
  const [refresh, setRefresh] = useState<PreviewRefresh>({ seq: 0, slow: false });
  const [previewStyle, setPreviewStyle] = useState("");
  const rootRef = useRef<string | undefined>(undefined);

  const load = (): Promise<void> => {
    const n = ++seq.current;
    return api<ProductDto>("/api/product", { file }).then((d) => {
      if (n !== seq.current) return;
      if (!edit.acceptLoad(d.hash)) return; // unsaved edits: never replaced by a newer file
      shown.current = sourceFiles(d);
      rootRef.current = d.product.root;
      setProblem(undefined);
      setDto(d);
    }, (e: unknown) => {
      if (n !== seq.current) return;
      if (!edit.acceptLoad(undefined)) return;
      setDto(undefined);
      setProblem(e instanceof ApiError && e.status === 404 ? `Product not found: ${file}` : e instanceof Error ? e.message : String(e));
    });
  };

  const loadRef = useRef(load);
  loadRef.current = load;
  const reload = useCallback(() => loadRef.current(), []);

  useEffect(() => { // new file: start clean
    loadedFor.current = file;
    setDto(undefined); setProblem(undefined); setScrollTo(undefined); setNotice(undefined); setScaleNode(undefined); setSmoothNode(undefined); setPreviewStyle("");
    shown.current = new Set([file]);
    load();
    return () => { seq.current++; };
  }, [file]); // eslint-disable-line react-hooks/exhaustive-deps

  const lastSeq = useRef(change.seq);
  useEffect(() => {
    if (change.seq === lastSeq.current) return;
    lastSeq.current = change.seq;
    if (!change.files || change.files.some((f) => shown.current.has(f))) load();
    if (change.files) previewAfter(change.files);
    else if (change.reconnect) setRefresh((r) => ({ seq: r.seq + 1, slow: false }));
  }, [change]); // eslint-disable-line react-hooks/exhaustive-deps

  // Own saves refresh the preview at once from the save result; the "changed" event that follows
  // within the 1 s debounce adds no second render.
  const previewAfterRef = useRef<(files: string[]) => void>(() => {});
  useEffect(() => onSaved((files) => previewAfterRef.current(files)), []);

  // The preview re-renders after a save of the product or of a file it uses: its JSON sources, or a
  // CSS file it uses (asked from the file's usedBy, since the product's CSS files are not listed here).
  // CSS and Dali files reach the server later (slow).
  const previewAfter = (files: string[]) => {
    const bump = (slow: boolean) => setRefresh((r) => ({ seq: r.seq + 1, slow }));
    const forFile = file;
    const dali = rootRef.current === "dali";
    const hits = files.filter((f) => shown.current.has(f));
    if (hits.length > 0) { bump(dali || hits.some((f) => f.endsWith(".css"))); return; }
    const css = files.filter((f) => f.endsWith(".css"));
    if (css.length === 0) return;
    void Promise.all(css.map((f) => api<FileDto>("/api/file", { file: f }).then((d) => d.usedBy?.some((u) => u.file === forFile) ?? false, () => false)))
      .then((used) => { if (used.some(Boolean) && loadedFor.current === forFile) bump(true); });
  };
  previewAfterRef.current = previewAfter;

  const layerIndex = dto ? Math.max(0, Math.min(route.layer ?? 0, dto.layers.length - 1)) : 0;
  const layer = dto?.layers[layerIndex];
  const go = (r: ProductRoute) => { window.location.hash = formatRoute(r); };

  const resolved = layer?.resolved;
  const resolvedRoot = useMemo(() => { if (resolved?.text === undefined) return undefined; try { return parseJsonDoc(resolved.text).value ?? undefined; } catch { return undefined; } }, [resolved?.text]);
  const mode: ProductMode = resolved || wanted === "variants" || wanted === "styles" || wanted === "press" || wanted === "customise" ? wanted : "raw"; // nothing to resolve (e.g. unparseable): show the raw text
  useHelpTopic(mode === "styles" ? "product-styles" : mode === "variants" ? "product-variants" : "product-text", mode !== "press" && mode !== "customise");
  useEffect(() => { setScrollTo(undefined); }, [mode, layerIndex]); // positions differ per text
  useEffect(() => { setScaleNode(undefined); setSmoothNode(undefined); setSettingsNode(undefined); }, [layerIndex, mode]);
  // A line to show in the Raw editor (e.g. a style override's Edit), once the text is there.
  const hasText = dto !== undefined;
  useEffect(() => {
    if (mode === "raw" && route.line !== undefined && dto) setScrollTo({ line: displayLineFor(dto.raw.sourceLines, route.line) });
  }, [mode, route.line, hasText]); // eslint-disable-line react-hooks/exhaustive-deps
  // With variants, an edit of a base-layer value asks: all variants, or this variant only.
  const variantName = layer ? layer.name ?? `Layer ${layerIndex + 1}` : "";
  const beforeSave = useMemo(() => !dto?.hasVariants || !layer ? undefined : (edits: JsonEdit[]) =>
    touchesBaseLayers(edits) ? new Promise<JsonEdit[] | undefined>((resolve) => setScopeAsk({ edits, resolve })) : Promise.resolve(edits), [dto, layer]);
  // The Raw tab edits the product file through its compact text; Resolved stays read-only.
  const target = useMemo<EditTarget | undefined>(() => mode !== "raw" || !dto || dto.text === undefined || !dto.hash ? undefined
    : { file, kind: "json", fileText: dto.text, hash: dto.hash, shownText: dto.raw.text, ...(beforeSave ? { beforeSave } : {}) }, [mode, dto, file, beforeSave]);
  const edit = useEdit(target, reload);
  const includes = useMemo(() => target ? { includes: (prefix: string) =>
    api<IncludesDto>("/api/includes", { product: file, prefix }) } : undefined, [target, file]);
  const qids = useMemo(() => new Set(dto?.qids ?? []), [dto]);
  const ids = useMemo(() => new Set(dto?.ids ?? []), [dto]);
  const root = useMemo(() => dto?.text === undefined ? undefined : parseJsonDoc(dto.text).value, [dto]);
  // The settings form follows its layer through reloads; it closes when the layer is no longer there.
  useEffect(() => {
    if (!settingsNode || !layer) return;
    const find = (ns: OutlineDto[]): OutlineDto | undefined => { for (const n of ns) { if (n.path.join("/") === settingsNode.path.join("/")) return n; const c = find(n.children); if (c) return c; } return undefined; };
    const now = find(layer.outline);
    if (!now || now.qid !== settingsNode.qid || now.layerType !== settingsNode.layerType) setSettingsNode(undefined);
    else if (now !== settingsNode) setSettingsNode(now);
  }, [layer]); // eslint-disable-line react-hooks/exhaustive-deps
  const resolvedStarts = useMemo(() => lineStarts(resolved?.text ?? ""), [resolved]);

  const marks = useMemo<Mark[] | undefined>(() => mode !== "resolved" || !resolved ? undefined : resolved.spans
    .filter((s) => s.source.via)
    .map((s) => ({ from: s.from, to: s.to, className: `src-${s.source.via}` })), [mode, resolved]); // hover tooltip carries the source

  const issueLines = useMemo(() => {
    const m = new Map<number, IssueDto[]>();
    if (!dto) return m;
    const add = (line: number, i: IssueDto) => { const l = m.get(line); if (l) l.push(i); else m.set(line, [i]); };
    for (const i of dto.issues) {
      if (i.line === undefined) continue;
      if (mode === "raw") {
        if ((i.file ?? file) !== file) continue;
        add(displayLineFor(dto.raw.sourceLines, i.line), i);
      } else if (resolved) {
        const f = i.file ?? file;
        const lines = new Set<number>();
        for (const s of resolved.spans) if (s.source.file === f && s.source.line === i.line) lines.add(lineOf(resolvedStarts, s.from));
        lines.forEach((l) => add(l, i));
      }
    }
    return m;
  }, [dto, mode, resolved, resolvedStarts, file]);

  const tooltip = useMemo(() => mode !== "resolved" || !resolved ? undefined : (pos: number) => {
    let best: (typeof resolved.spans)[number] | undefined;
    for (const s of resolved.spans) if (s.from <= pos && pos < s.to && (!best || s.to - s.from <= best.to - best.from)) best = s;
    if (!best) return undefined;
    const { file: f, line, via } = best.source;
    return { text: `from ${f}${line ? `:${line}` : ""}${via ? ` (via ${VIA[via]})` : ""}`,
      link: formatRoute({ view: "file", file: f, ...(line === undefined ? {} : { line }) }) };
  }, [mode, resolved]);

  if (problem) return <p className="error" role="alert">{problem}</p>;
  if (!dto) return <p className="note">Loading…</p>;

  const pick = (n: OutlineDto) => {
    if (mode === "resolved" && n.span) { setScrollTo({ pos: n.span[0] }); return; }
    const { file: f, line } = n.source;
    if (mode === "raw" && f === file && line !== undefined) {
      setScrollTo({ line: displayLineFor(dto.raw.sourceLines, line) });
    } else go2(f, line);
  };
  const go2 = (f: string, line?: number) => { window.location.hash = formatRoute({ view: "file", file: f, ...(line === undefined ? {} : { line }) }); };

  const p = dto.product;
  // Structural actions edit the product file's exact text: possible while it is readable and unmodified here.
  const actions = dto.text === undefined || !dto.hash || !layer ? undefined : (n: OutlineDto, pos: { index: number; count: number }) => {
    const text = dto.text!, hash = dto.hash!;
    const targets: MoveTarget[] = [];
    const within = (m: OutlineDto) => m.path.length >= n.path.length && n.path.every((x, i) => m.path[i] === x);
    const collect = (m: OutlineDto) => {
      const arr = m.inFile && !within(m) ? layersArrayAt(root, m.path) : undefined;
      if (arr) targets.push({ label: `${m.kind === "view" ? "view" : "group"} ${m.kind === "view" ? Number(m.path[m.path.length - 1]) + 1 : nodeLabel(m)}`, path: [...m.path, "layers"], count: arr.length });
      m.children.forEach(collect);
    };
    if (n.kind === "layer") layer.outline.forEach(collect);
    return <LayerActions node={n} index={pos.index} count={pos.count} productFile={file} text={text} root={root} hash={hash} qids={qids} ids={ids} targets={targets}
      {...(edit.dirty ? { blocked: "Save or discard your edits first" } : {})} notify={setNotice} onChanged={() => { void reload(); }} />;
  };
  const text = mode === "raw" ? dto.raw.text : resolved?.text;
  const hasStyles = p.root === "wms" && root !== null && typeof root === "object" && !Array.isArray(root) && Array.isArray(root.styles);
  const layerButtons = (n: OutlineDto) => (
    <>
      {p.root === "wms" && <button className="scale-button" aria-label={`Settings of ${nodeTitle(n)}`} title="Settings as a form"
        aria-pressed={settingsNode !== undefined && settingsNode.path.join("/") === n.path.join("/")}
        onClick={() => { setScaleNode(undefined); setSmoothNode(undefined); setSettingsNode(n); }}>settings</button>}
      {(n.layerType === "isoband" || n.layerType === "isoline") &&
        <button className="scale-button" aria-label={`Colour scale of ${n.qid ?? n.layerType}`} title="Colour scale" onClick={() => { setSmoothNode(undefined); setSettingsNode(undefined); setScaleNode(n); }}>scale</button>}
      {(n.layerType === "isoband" || n.layerType === "isoline" || n.layerType === "isolabel") &&
        <button className="scale-button" aria-label={`Smoothing of ${n.qid ?? n.layerType}`} title="Smoothing" onClick={() => { setScaleNode(undefined); setSettingsNode(undefined); setSmoothNode(n); }}>smooth</button>}
    </>
  );
  const variantCtx: VariantContext | undefined = dto.hasVariants && layer && scaleNode && dto.text !== undefined && dto.hash ? {
    index: layer.index, name: variantName, productFile: file, productText: dto.text, productHash: dto.hash, qids,
    ...(scaleNode.qid !== undefined ? { layerQid: scaleNode.qid } : {}), ...(scaleNode.inFile ? { layerPath: scaleNode.path } : {}),
  } : undefined;
  const pane = () => {
    if (mode === "styles") return <StylesView product={file} change={change} previewed={previewStyle} {...(slot.host ? { onPreview: setPreviewStyle } : {})} />;
    if (mode === "variants") return dto.text === undefined || !dto.hash ? <p className="note">The product file cannot be read.</p> : (
      <VariantsTable productFile={file} text={dto.text} hash={dto.hash} selected={layer?.index} notify={setNotice} onChanged={() => { void reload(); }}
        onSelect={(vi) => { const at = dto.layers.findIndex((l) => l.index === vi); if (at >= 0) go({ ...route, layer: at }); }} />
    );
    if (settingsNode) return <WmsSettings node={settingsNode} file={file} hash={dto.text === undefined ? undefined : dto.hash} root={root ?? undefined} resolved={resolvedRoot}
      {...(beforeSave ? { beforeSave } : {})} {...(edit.dirty ? { blocked: "Save or discard your edits first" } : {})}
      {...(dto.hasVariants && layer ? { variant: layer.index } : {})}
      {...(settingsNode.layerType === "isoband" || settingsNode.layerType === "isoline" ? { onScale: () => { const n = settingsNode; setSettingsNode(undefined); setScaleNode(n); } } : {})}
      notify={setNotice} onSaved={reload} onClose={() => setSettingsNode(undefined)} />;
    if (smoothNode) return <SmoothingPanel target={{ product: file, layer: smoothNode.path, ...(dto.hasVariants && layer ? { variant: layer.index } : {}) }}
      change={change} onClose={() => setSmoothNode(undefined)} />;
    if (scaleNode) return <ScaleEditor target={{ product: file, layer: scaleNode.path, ...(dto.hasVariants && layer ? { variant: layer.index } : {}) }}
      change={change} onClose={() => setScaleNode(undefined)} {...(variantCtx ? { variant: variantCtx } : {})} />;
    return text === undefined ? <p className="note">No resolved text for this layer.</p> : (
      <CodeView text={text} lineNumbers={mode === "raw" ? dto.raw.sourceLines : undefined} marks={marks}
        issueLines={issueLines} tooltip={tooltip} scrollTo={scrollTo} onScrolled={onScrolled} {...(target ? { ...edit.editorProps, schema: includes } : {})} />
    );
  };
  const previewRoot = p.root === "wms" || p.root === "dali" ? p.root : undefined;
  // The Zoom levels strip: the layers of the outline with their limits; an edit saved at once like the settings form.
  const zoomNodes = layer && previewRoot === "wms" ? flatLayers(layer.outline) : [];
  const zoomRows: ZoomRow[] = zoomNodes.map((n) => {
    const v = valueAt(n.inFile ? root ?? undefined : resolvedRoot, n.path);
    const o = v !== null && typeof v === "object" && !Array.isArray(v) ? v : {};
    const lim = (k: string) => (typeof o[k] === "number" ? o[k] : undefined);
    const min = lim("minresolution"), max = lim("maxresolution");
    const readOnly = !n.inFile ? "Included from another file: edit it there" : edit.dirty ? "Save or discard your edits first" : undefined;
    return { key: n.path.join("/"), title: nodeTitle(n), ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}), ...(readOnly ? { readOnly } : {}) };
  });
  const setMeta = async (key: "title" | "abstract" | "keyword", value: JsonValue | undefined) => {
    if (!dto.hash || root === undefined) return;
    const has = root !== null && typeof root === "object" && !Array.isArray(root) && Object.hasOwn(root, key);
    const edits: JsonEdit[] = value === undefined ? (has ? [{ op: "remove", path: [key] }] : []) : [{ op: "set", path: [key], value }];
    if (edits.length === 0) return;
    const out = await saveBatch({ label: `The ${key} of the product`, edits: [{ file, baseHash: dto.hash, json: edits }] });
    if (out.kind !== "saved") setNotice({ kind: "error", text: out.kind === "conflict" ? "The file changed meanwhile; it was read again, try once more." : out.kind === "refused" ? out.reason : out.message });
    await reload();
  };
  const setZoomLimits = async (key: string, limits: ZoomLimits) => {
    const n = zoomNodes.find((x) => x.path.join("/") === key);
    if (!n || !dto.hash || root === undefined) return;
    const edits = zoomLimitEdits(root as JsonValue, n.path, limits);
    const scoped = beforeSave ? await beforeSave(edits) : edits;
    if (!scoped || scoped.length === 0) return;
    const out = await saveBatch({ label: `Zoom levels of ${nodeTitle(n)}`, edits: [{ file, baseHash: dto.hash, json: scoped }] });
    if (out.kind !== "saved") setNotice({ kind: "error", text: out.kind === "conflict" ? "The file changed meanwhile; it was read again, try once more." : out.kind === "refused" ? out.reason : out.message });
    await reload();
  };
  // A variant without a name is not published by the server: previewing must not fall back to another variant.
  const unnamedVariant = dto.hasVariants && layer !== undefined && !layer.name;
  const preview = slot.host && createPortal(unnamedVariant
    ? <p className="note">This variant has no name; the server does not publish it, so there is no preview.</p>
    : previewRoot
    ? <PreviewPanel key={file} product={file} root={previewRoot} {...(dto.hasVariants && layer?.name ? { variant: layer.name } : {})} refresh={refresh}
        paused={!slot.visible} {...(slot.server ? { server: slot.server } : {})} style={previewStyle} onStyle={setPreviewStyle}
        {...(previewRoot === "wms" ? { meta: dto.hasVariants ? { readOnly: "A product with variants: edit the titles in the Raw text (each variant may have its own)" }
          : edit.dirty ? { readOnly: "Save or discard your edits first" } : dto.hash && dto.text !== undefined ? { onSet: setMeta } : { readOnly: "The product file cannot be read" } } : {})}
        {...(zoomRows.length ? { zoom: { rows: zoomRows, ...(dto.hash && dto.text !== undefined ? { onLimits: (k: string, l: ZoomLimits) => { void setZoomLimits(k, l); } } : {}) } } : {})}
        {...(previewRoot === "wms" && layer && mode !== "styles" && mode !== "variants" ? { onPick: (qids: string[]) => {
          const n = pickedNode(layer.outline, qids);
          if (!n) { setNotice({ kind: "note", text: `${qids[0]} is not in the outline of this product` }); return; }
          setScaleNode(undefined); setSmoothNode(undefined); setSettingsNode(n);
        } } : {})} />
    : <p className="note">Preview is available for wms and dali products.</p>, slot.host);
  return (
    <SuggestionsProvider file={file} hash={dto.hash} root={root}>
    <div className="product">
      {preview}
      <header className="phead">
        <h2>{p.name}</h2>
        <span className="note">{p.root} / {p.customer}</span>
        {p.layerName && <span>layer <span className="layer-name">{p.layerName}</span></span>}
        <span className="toggle">
          <button aria-pressed={mode === "resolved"} onClick={() => go({ ...route, mode: "resolved" })}>Resolved</button>
          <button aria-pressed={mode === "raw"} onClick={() => go({ ...route, mode: "raw" })}>Raw</button>
          {hasStyles && <button aria-pressed={mode === "styles"} onClick={() => go({ ...route, mode: "styles" })}>Styles</button>}
          {dto.hasVariants && <button aria-pressed={mode === "variants"} onClick={() => go({ ...route, mode: "variants" })}>Variants</button>}
          {p.root === "dali" && <button aria-pressed={mode === "press"} title="The page as a canvas: select, move and group" onClick={() => go({ ...route, mode: "press" })}>Press</button>}
          {p.root === "dali" && templateInfo(root ?? null) && <button aria-pressed={mode === "customise"} title="The template's fields with the page" onClick={() => go({ ...route, mode: "customise" })}>Customise</button>}
        </span>
        {edit.bar}
      </header>
      {edit.overlays}
      <Suggestions product={file} change={change} />
      {scopeAsk && dto.text !== undefined && layer && (
        <ScopeDialog variant={variantName} overridden={overriddenKeys(dto.text, scopeAsk.edits, layer.index)} plan={(qid) => {
          const added = qid === undefined ? undefined : (() => { const r = variantOnlyEdits(dto.text!, scopeAsk.edits, layer.index, qids); return !r.ok && "needsQid" in r ? { layer: r.needsQid.layer, qid } : undefined; })();
          return variantOnlyEdits(dto.text!, scopeAsk.edits, layer.index, qids, added);
        }}
          onAll={() => { scopeAsk.resolve(scopeAsk.edits); setScopeAsk(undefined); }}
          onVariant={(edits) => { scopeAsk.resolve(edits); setScopeAsk(undefined); }}
          onCancel={() => { scopeAsk.resolve(undefined); setScopeAsk(undefined); }} />
      )}
      {notice && <p className={notice.kind === "error" ? "error" : "note"} role={notice.kind === "error" ? "alert" : "status"}>{notice.text}</p>}
      {dto.hasVariants && (
        <p className="note">This file publishes only its variants ({dto.layers.length} layers){" "}
          <select value={layerIndex} onChange={(e) => go({ ...route, layer: Number(e.target.value) })}>
            {dto.layers.map((l) => <option key={l.index} value={l.index}>{l.name ?? `Layer ${l.index + 1}`}</option>)}
          </select>
        </p>
      )}
      {mode === "customise" ? (
        dto.text === undefined || !dto.hash || p.root !== "dali"
          ? <p className="note">{p.root !== "dali" ? "Templates are for Dali products." : "The product file cannot be read."}</p>
          : <PressCustomiser file={file} hash={dto.hash} root={root} refresh={refresh.seq} notify={setNotice} onSaved={reload} />
      ) : mode === "press" ? (
        dto.text === undefined || !dto.hash || p.root !== "dali"
          ? <p className="note">{p.root !== "dali" ? "The press canvas is for Dali products." : "The product file cannot be read."}</p>
          : <PressView file={file} hash={dto.hash} root={root} {...(resolvedRoot !== undefined ? { resolved: resolvedRoot } : {})} refresh={refresh.seq} notify={setNotice} onSaved={reload} />
      ) : <div className="pbody">
        {layer && <aside className="outline-pane"><Outline nodes={layer.outline} onPick={pick} productFile={file} variant={dto.hasVariants ? layer?.name : undefined} actions={actions} extra={layerButtons} /></aside>}
        <div className="code-pane">{pane()}</div>
      </div>}
      <IssueList issues={dto.issues} productFile={file} />
    </div>
    </SuggestionsProvider>
  );
}

function lineStarts(text: string): number[] {
  const s = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) s.push(i + 1);
  return s;
}
