// The press canvas: the page rendered by the SmartMet Server with each element marked by its layer qid, with
// Illustrator-like selection, moving, grouping and a layer list. Edits go to the product file through /api/edit.

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { moveArea, timesToRepeatEdits, templateFields, applyJsonEdits, pasteLayers, walkPress, alignDeltas, renameEdits, stackEdits, type StackHow, snapDelta, type AlignHow, addBlockEdits, addLayerEdits, duplicateEdits, insertLayerEdits, unusedQid, type CatalogItem, makeShapeEdits, exposeEdits, MAP_BLOCK_TYPE, newMap, newSuperblock, groupEdits, repeatCount, repeatEdits, repeatQidClashes, NEW_LAYER_KINDS, NEW_LAYER_LABELS, type NewLayerKind, isExposed, moveEdits, moveKind, pressTree, resizeEdits, RESIZABLE, shapeEdits, shapeOf, stationOf, structSettings, ungroupEdits, type JsonEdit, type JsonValue, type PressEditResult, type PressNode } from "@smartmet-layer-editor/core";
import { getText, getBlob } from "../api";
import { PressImagePicker } from "./PressImagePicker";
import { PressCatalogue } from "./PressCatalogue";
import { areaOf, Field, PressAddBlock, SuperblockForm, usePressBlocks, WeathermapForm, type BlockChoice } from "./PressBlocks";
import { DataRow, FontRow, TableForm } from "./PressTable";
import { ChartForm } from "./PressChart";
import { RepeatForm } from "./PressRepeat";

/** The copies the repeats around a node make together (1 outside a repeat): the product of their counts. */
function enclosingCopies(root: JsonValue, n: PressNode): number {
  let copies = 1;
  for (let p = n.parent; p; p = p.parent) {
    if (p.kind !== "repeat") continue;
    const v = p.path.reduce<JsonValue | undefined>((c, k) => (c !== null && typeof c === "object" ? (c as Record<string | number, JsonValue>)[k] : undefined), root);
    copies *= Math.max(1, repeatCount(v));
  }
  return copies;
}
import { formatRoute } from "../route";
import { SLOW_MS } from "./PreviewPanel";
import { saveBatch } from "../edit/session";
import { copyMarkPattern, hitOfMarks, nodeOfMark, pickTarget, qidIndex, sanitizeSvg, within, type Tool } from "../press/select";
import { analyseLayout, pageFamilies } from "../press/layout";
import { classAreas, contourTargets, coverageBands, coverageFindings, extremesFindings, sizeFindings, substitutionsFor } from "../press/probes";
import { loadServerFonts } from "../press/serverFonts";
import { useEditorSuggestions, useQuiet } from "./EditorSuggestions";
import { Fold } from "./Fold";
import { EffectsGroup } from "./Effects";
import { ExposeContext, panelSettings, pressBlockSettings, PressProperties } from "./PressProperties";
import { PressTemplate } from "./PressTemplate";
import { PressPalette } from "./PressPalette";
import { PressSettingsFile } from "./PressSettingsFile";
import { PressShape, type Pt } from "./PressShape";
import { ReferenceControl, ReferenceImage, useReference } from "./PressReference";
import { RegionPicker, type RegionSave } from "./PressRegion";
import { DataSources, ProducerUsers } from "./PressData";
import { useHelpTopic } from "../help/Help";

export interface PressViewProps {
  file: string;
  /** the product file's hash (its parsed text is root) */
  hash: string;
  root: JsonValue | undefined;
  /** the product resolved (includes expanded): the contours probe renders send */
  resolved?: JsonValue;
  /** bumped when the files may have changed: the page is rendered again */
  refresh: number;
  /** reloads the product after a save; resolves once applied */
  onSaved: () => Promise<void>;
  notify: (n: { kind: "error" | "note"; text: string }) => void;
}

interface Drag {
  x: number; y: number; dx: number; dy: number; moved: boolean; els: { el: Element; base: string | null }[];
  /** what the drag snaps to, measured when it starts: the selection's box and the lines, in page units */
  snap?: { box: { qid: string; x: number; y: number; w: number; h: number }; xs: number[]; ys: number[]; tol: number; m: DOMMatrix };
}
/** How near, in screen pixels, an edge or centre comes before it snaps. */
const SNAP_PX = 4;

const MARK = "[data-qid]";
type Box = { qid: string; x: number; y: number; w: number; h: number; here?: boolean };
const isObjValue = (v: JsonValue | undefined): v is { [k: string]: JsonValue } => typeof v === "object" && v !== null && !Array.isArray(v);
const valueAtPath = (root: JsonValue, path: (string | number)[]): JsonValue | undefined =>
  path.reduce<JsonValue | undefined>((c, k) => (Array.isArray(c) ? c[k as number] : isObjValue(c) ? c[k as string] : undefined), root);
const customerOf = (file: string): string | undefined => /^dali\/customers\/([^/]+)\//.exec(file)?.[1];

/** The `<qid>/<i>` mark of the station group around el inside the pointgrid layer qid, if any. */
function stationMark(el: Element, qid: string): string | undefined {
  for (let e: Element | null = el; e; e = e.parentElement) {
    const m = e.getAttribute("data-qid");
    if (m && m.startsWith(`${qid}/`) && /\/\d+$/.test(m)) return m;
    if (m === qid) return undefined;
  }
  return undefined;
}
/** The `<map qid>/<i>` of the town drawn around el inside the weather map qid (its `<qid>[.<copy>].towns<k>/<i>` part). */
function townMark(el: Element, qid: string): string | undefined {
  const esc = qid.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(^|\\.)${esc}(\\.\\d+)?\\.towns\\d*\\/(\\d+)$`);
  for (let e: Element | null = el; e; e = e.parentElement) {
    const m = re.exec(e.getAttribute("data-qid") ?? "");
    if (m) return `${qid}/${m[3]}`;
  }
  return undefined;
}
const cssEscape = (s: string) => s.replace(/["\\]/g, "\\$&");
const label = (n: PressNode) => n.qid ?? (n.include ? n.include : `(${n.kind})`);

/** The vector (dx, dy) in screen pixels as a vector in the user units of el's coordinate system. */
function toUserVector(el: SVGGraphicsElement, dx: number, dy: number): [number, number] {
  const m = typeof el.getScreenCTM === "function" ? el.getScreenCTM() : null;
  if (!m) return [dx, dy];
  const inv = m.inverse();
  return [inv.a * dx + inv.c * dy, inv.b * dx + inv.d * dy];
}

export function PressView({ file, hash, root, resolved, refresh, onSaved, notify }: PressViewProps) {
  const tree = useMemo(() => pressTree(root ?? null), [root]);
  const reference = useReference(file);
  // the region picker of a weather map
  const [regionFor, setRegionFor] = useState<string>();
  // Move content: a drag on this weather map pans its area instead of moving the map
  const [contentFor, setContentFor] = useState<string>();
  const pan = useRef<{ x: number; y: number; moved: boolean; els: { el: Element; base: string | null }[] } | undefined>(undefined);
  // Simple (the default): the basic tools, and of a layer its template fields; Advanced: everything. Per browser.
  const MODE = "slayer.press.mode";
  const [advanced, setAdvancedState] = useState(() => { try { return localStorage.getItem(MODE) === "advanced"; } catch { return false; } });
  const setAdvanced = (on: boolean) => {
    setAdvancedState(on);
    if (!on) setTool("select");
    try { localStorage.setItem(MODE, on ? "advanced" : "simple"); } catch { /* no storage */ }
  };
  useHelpTopic(advanced ? "press-canvas" : "press-canvas-simple");
  // the layer list: a filter of names and types, and folded groups (this session)
  const [filter, setFilter] = useState("");
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const shownRows = useMemo(() => {
    const f = filter.trim().toLowerCase();
    if (f === "") return undefined;
    const out = new Set<PressNode>();
    for (const n of walkPress(tree)) {
      if (!(n.qid ?? "").toLowerCase().includes(f) && !n.kind.toLowerCase().includes(f)) continue;
      for (let p: PressNode | undefined = n; p && !out.has(p); p = p.parent) out.add(p);
    }
    return out;
  }, [filter, tree]);
  const index = useMemo(() => qidIndex(tree), [tree]);
  const [svgText, setSvgText] = useState<string>();
  const [problem, setProblem] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [tool, setTool] = useState<Tool>("select");
  const [selected, setSelectedState] = useState<string[]>([]);
  // The selection as of the last event: two clicks before a re-render must not read a stale one.
  const selectedRef = useRef<string[]>([]);
  const setSelected = (v: string[] | ((s: string[]) => string[])) => {
    const next = typeof v === "function" ? v(selectedRef.current) : v;
    selectedRef.current = next;
    setSelectedState(next);
  };
  const [isolation, setIsolation] = useState<string>();
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [locked, setLocked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [again, setAgain] = useState(0); // bumped after a failed save: the page is rendered again at once
  const [zoom, setZoom] = useState<"fit" | number>("fit");
  const [natural, setNatural] = useState(0);
  // The render settings, entered by hand and kept per product in this browser: the data time (a press product
  // defaults to the run hour), the run time and the day shift (press-layers.md §9.6).
  const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/;
  const timeF = useStoredField(`slayer.press.time:${file}`, (t) => (UTC.test(t) ? undefined : "Time must be UTC like 2026-11-21T06:00Z"), notify);
  const runtimeF = useStoredField(`slayer.press.runtime:${file}`, (t) => (UTC.test(t) ? undefined : "Run time must be UTC like 2026-11-22T13:00Z"), notify);
  const dayshiftF = useStoredField(`slayer.press.dayshift:${file}`, (t) => (/^-?\d{1,3}$/.test(t) ? undefined : "Day shift must be a whole number of days"), notify);
  const time = timeF.value;
  const [boxes, setBoxes] = useState<Box[]>([]);
  // what a click at the pointer would select (a qid, or a station mark <qid>/<i>), and its outlines
  const [hover, setHover] = useState<string>();
  const [hoverBoxes, setHoverBoxes] = useState<Box[]>([]);
  const hoverAt = useRef<Element | undefined>(undefined); // the element under the pointer: the label goes on its copy
  const [hoverMark, setHoverMark] = useState<string>(); // its nearest mark: another copy moves the label
  // the coordinate frame of the one selected shaped textblock: its layer coordinates (those of the parent element)
  const [shapeFrame, setShapeFrame] = useState<{ qid: string; toPage: DOMMatrix; parent: SVGGraphicsElement }>();
  const host = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | undefined>(undefined);
  const seq = useRef(0);

  // The page: rendered again after every save (the file hash changes) and on refresh.
  // After a change of the file the server sees it only after a while (Dali files, ~12 s): the page is rendered
  // then; meanwhile the canvas keeps showing the change itself (moved elements stay where they were put).
  // While changes keep coming the page is still rendered every ~12 s (from the first change not yet shown), and once
  // more ~12 s after the last.
  const shownHash = useRef(hash);
  const pendingSince = useRef<number | undefined>(undefined);
  const applied = useRef(0);
  const shownKey = useRef("");
  useEffect(() => {
    const n = ++seq.current;
    const changed = shownHash.current !== hash;
    shownHash.current = hash;
    setLoading(true);
    setUpdating(changed);
    const timers: ReturnType<typeof setTimeout>[] = [];
    const iso = (t: string) => t.replace(/T(\d{2}:\d{2})Z$/, "T$1:00Z");
    const params: Record<string, string> = { product: file, format: "svg", qid: "1" };
    if (time !== "") params.time = iso(time);
    if (runtimeF.value !== "") params.runtime = iso(runtimeF.value);
    if (dayshiftF.value !== "") params.dayshift = dayshiftF.value;
    // the same page at the same times: only the file has changed since
    const key = JSON.stringify(params);
    shownKey.current = key;
    const fetchPage = () => getText("/api/preview/map", params).then((r) => {
      // a page older than the one shown is dropped; one rendered before a newer change is still shown meanwhile
      if (n < applied.current || key !== shownKey.current) return;
      applied.current = n;
      const latest = n === seq.current;
      if (latest) { setLoading(false); setUpdating(false); }
      // a page newer than the last error clears it (an error also counts as applied, so an older page cannot)
      if (r.ok) { setSvgText(r.value); setProblem(undefined); return; }
      if (!latest) return;
      const b = r.body as { error?: string; text?: string } | undefined;
      const msg = b?.error === "no-server" ? "No SmartMet Server: start one from the preview to see the page." : b?.text ?? b?.error ?? `The page could not be rendered (${r.status})`;
      setProblem(/time has not been set/i.test(msg) && time === "" ? `${msg}: enter a time inside the data period above.` : msg);
    }, (e: unknown) => { if (n === seq.current) { setLoading(false); setUpdating(false); setProblem(e instanceof Error ? e.message : String(e)); } });
    if (changed) {
      const now = Date.now();
      const since = (pendingSince.current ??= now);
      if (since !== now) timers.push(setTimeout(() => { pendingSince.current = undefined; void fetchPage(); }, Math.max(0, since + SLOW_MS - now)));
      timers.push(setTimeout(() => { pendingSince.current = undefined; void fetchPage(); }, SLOW_MS));
    } else {
      pendingSince.current = undefined;
      void fetchPage();
    }
    return () => timers.forEach(clearTimeout);
  }, [file, hash, refresh, time, runtimeF.value, dayshiftF.value, again]);

  // A selection inside a folded group opens it.
  useEffect(() => {
    setFolded((f) => {
      if (f.size === 0) return f;
      const open = new Set(f);
      for (const q of selected) for (let p = index.get(q.replace(/\/\d+$/, ""))?.parent; p; p = p.parent) if (p.qid !== undefined) open.delete(p.qid);
      return open.size === f.size ? f : open;
    });
  }, [selected, index]);

  // Selection that no longer exists (after an undo, ungroup, edit elsewhere) is dropped.
  useEffect(() => {
    setSelected((s) => { const k = s.filter((q) => index.has(q) || stationOf(root ?? null, q) !== undefined); return k.length === s.length ? s : k; });
    setIsolation((g) => (g !== undefined && !index.get(g)?.group ? undefined : g));
  }, [index]);

  const currentScale = (): number => { const svg = svgRoot(); return svg && natural > 0 ? svg.getBoundingClientRect().width / natural || 1 : 1; };
  const svgRoot = (): SVGSVGElement | null => host.current?.querySelector("svg") ?? null;
  // a layer inside a repeat is drawn once per copy, marked <repeat qid>.<qid>.<i>
  const elementsOf = (qid: string): Element[] => {
    // a town of a weather map: its marks in every time part (<map>.towns<k>/<i>), in every copy of a repeat
    const town = /^(.*)\/(\d+)$/.exec(qid);
    if (town && index.get(town[1]!)?.kind === MAP_BLOCK_TYPE) {
      const re = new RegExp(`(^|\\.)${town[1]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\.\\d+)?\\.towns\\d*\\/${town[2]}$`);
      return Array.from(host.current?.querySelectorAll(MARK) ?? []).filter((e) => re.test(e.getAttribute("data-qid")!));
    }
    const exact = Array.from(host.current?.querySelectorAll(`[data-qid="${cssEscape(qid)}"]`) ?? []);
    const n = index.get(qid), re = n ? copyMarkPattern(n) : undefined;
    if (!re) return exact;
    return [...exact, ...Array.from(host.current?.querySelectorAll(MARK) ?? []).filter((e) => re.test(e.getAttribute("data-qid")!))];
  };

  // Inline the sanitised page.
  useEffect(() => {
    const h = host.current;
    if (!h) return;
    if (svgText === undefined) { h.replaceChildren(); return; }
    const svg = sanitizeSvg(svgText);
    if (typeof svg === "string") { setProblem(svg); h.replaceChildren(); return; }
    svg.classList.add("press-page");
    // Without a viewBox the page cannot be scaled: give it one from its width and height.
    const w = parseFloat(svg.getAttribute("width") ?? ""), ht = parseFloat(svg.getAttribute("height") ?? "");
    if (!svg.hasAttribute("viewBox") && w > 0 && ht > 0) svg.setAttribute("viewBox", `0 0 ${w} ${ht}`);
    if (w > 0) setNatural(w);
    h.replaceChildren(document.importNode(svg, true));
  }, [svgText]);

  // Zoom: "fit" fills the canvas width; otherwise a factor of the page's own size.
  useEffect(() => {
    const svg = svgRoot();
    if (!svg) return;
    svg.style.width = zoom === "fit" ? "100%" : `${natural * zoom}px`;
    svg.style.height = "auto";
    // the box around the page (it carries the shadow) is as wide as the page
    if (host.current) host.current.style.width = zoom === "fit" ? "" : "fit-content";
    measure();
  }, [zoom, natural, svgText]); // eslint-disable-line react-hooks/exhaustive-deps

  // Hidden layers (session only) and the selection boxes, in the page's own coordinates.
  const measure = useCallback(() => {
    const svg = svgRoot();
    if (!svg) { setBoxes([]); return; }
    for (const el of Array.from(svg.querySelectorAll(MARK))) {
      const q = el.getAttribute("data-qid")!;
      const n = nodeOfMark(index, q);
      (el as SVGElement).style.display = n && [...hidden].some((h) => { const hn = index.get(h); return hn !== undefined && within(n, new Set([hn])); }) ? "none" : "";
    }
    const rootM = typeof svg.getScreenCTM === "function" ? svg.getScreenCTM() : null;
    setShapeFrame(undefined);
    if (!rootM) { setBoxes([]); return; }
    const inv = rootM.inverse();
    const one = selected.length === 1 ? index.get(selected[0]!) : undefined;
    const parent = one && shapeOf(valueOf(one)) ? elementsOf(one.qid!)[0]?.parentElement as unknown as SVGGraphicsElement | null : null;
    const pm = parent && typeof parent.getScreenCTM === "function" ? parent.getScreenCTM() : null;
    if (one && parent && pm) setShapeFrame({ qid: one.qid!, toPage: inv.multiply(pm), parent });
    setBoxes(selected.flatMap((q) => outlines(q, inv)));
  }, [selected, hidden, index, svgText, root]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { measure(); }, [measure]);

  /** The boxes of all elements of a qid (every copy inside a repeat), in the page's coordinates (inv: page from screen). */
  const outlines = (q: string, inv: DOMMatrix, at?: Element): Box[] => {
    const out: Box[] = [];
    for (const el of elementsOf(q)) {
      const g = el as SVGGraphicsElement;
      if (typeof g.getBBox !== "function" || typeof g.getScreenCTM !== "function") continue;
      let b: DOMRect;
      try { b = g.getBBox(); } catch { continue; }
      const m = g.getScreenCTM();
      if (!m) continue;
      const t = inv.multiply(m);
      const pts = [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]].map(([x, y]) => new DOMPoint(x, y).matrixTransform(t));
      const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
      out.push({ qid: q, x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), ...(at && el.contains(at) ? { here: true } : {}) });
    }
    return out;
  };

  // The hover outline: not over an item already selected (its selection box shows it).
  const shownHover = hover !== undefined && !selected.includes(hover) ? hover : undefined;
  useEffect(() => {
    const svg = svgRoot();
    const rootM = shownHover !== undefined && svg && typeof svg.getScreenCTM === "function" ? svg.getScreenCTM() : null;
    setHoverBoxes(rootM ? outlines(shownHover!, rootM.inverse(), hoverAt.current) : []);
  }, [shownHover, hoverMark, hidden, index, svgText, root]); // eslint-disable-line react-hooks/exhaustive-deps
  const hoverLabel = (q: string): string => {
    const n = index.get(q);
    if (n) return `${q} · ${n.kind}`;
    return `${q} · ${index.get(q.replace(/\/\d+$/, ""))?.kind === MAP_BLOCK_TYPE ? "town" : "station"}`;
  };

  const lockedNodes = useMemo(() => new Set([...locked].map((q) => index.get(q)).filter((n): n is PressNode => n !== undefined)), [locked, index]);
  const isoNode = isolation === undefined ? undefined : index.get(isolation);

  /** Saves the edits of the product; `create` is a new stylesheet written in the same save. */
  // Saves run one after another, each on the file as the one before left it: edits typed in quick succession
  // (a width, then a height) do not conflict with each other.
  const hashRef = useRef(hash);
  useEffect(() => { hashRef.current = hash; }, [hash]);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const save = (r: PressEditResult, what: string, create?: { file: string; text: string }): Promise<boolean> => {
    if (!r.ok) { notify({ kind: "error", text: r.reason }); return Promise.resolve(false); }
    if (r.edits.length === 0) return Promise.resolve(false);
    const run = () => saveNow(r, what, create);
    const p = queue.current.then(run, run);
    queue.current = p.catch(() => undefined);
    return p;
  };
  const saveNow = async (r: PressEditResult, what: string, create?: { file: string; text: string }): Promise<boolean> => {
    if (!r.ok) { notify({ kind: "error", text: r.reason }); return false; }
    if (r.edits.length === 0) return false;
    setBusy(true);
    try {
      // a created SVG filter is written as it is; a stylesheet with no edits
      const made = create ? [create.file.endsWith(".svg") ? { file: create.file, baseHash: "", create: create.text } : { file: create.file, baseHash: "", create: create.text, css: [] }] : [];
      const out = await saveBatch({ edits: [...made, { file, baseHash: hashRef.current, json: r.edits as JsonEdit[] }], label: what });
      if (out.kind === "saved") {
        const h = out.response.files.find((f) => f.file === file)?.hash;
        if (h) hashRef.current = h;
        await onSaved();
        return true;
      }
      setAgain((a) => a + 1);
      notify({ kind: "error", text: out.kind === "conflict" ? "The file changed meanwhile; it was read again, try once more." : out.kind === "refused" ? out.reason : out.message });
      if (out.kind === "conflict") await onSaved();
      return false;
    } finally { setBusy(false); }
  };

  const hitNode = (target: EventTarget | null): PressNode | undefined => {
    const marks: string[] = [];
    for (let el = target instanceof Element ? target.closest(MARK) : null; el; el = el.parentElement?.closest(MARK) ?? null) marks.push(el.getAttribute("data-qid")!);
    return hitOfMarks(index, marks);
  };

  /**
   * What a drag of the selection snaps to: the edges and centres of the items beside the first selected one and
   * beside each group it is in, and of the page, with the selection's box; all in page units.
   */
  const snapTargets = (sel: string[]): Drag["snap"] | undefined => {
    const svg = svgRoot();
    const m = svg && typeof svg.getScreenCTM === "function" ? svg.getScreenCTM() : null;
    const first = sel.length > 0 ? index.get(sel[0]!.replace(/\/\d+$/, "")) : undefined;
    if (!svg || !m || !first) return undefined;
    const inv = m.inverse();
    const union = (bs: Box[]) => {
      if (bs.length === 0) return undefined;
      const x = Math.min(...bs.map((b) => b.x)), y = Math.min(...bs.map((b) => b.y));
      return { qid: "", x, y, w: Math.max(...bs.map((b) => b.x + b.w)) - x, h: Math.max(...bs.map((b) => b.y + b.h)) - y };
    };
    const box = union(sel.flatMap((q) => outlines(q, inv)));
    if (!box) return undefined;
    const xs: number[] = [], ys: number[] = [];
    const vb = svg.viewBox?.baseVal;
    if (vb && vb.width > 0) { xs.push(vb.x, vb.x + vb.width / 2, vb.x + vb.width); ys.push(vb.y, vb.y + vb.height / 2, vb.y + vb.height); }
    // the items beside it, and beside each group it is in (not those groups themselves: they hold it)
    const around: PressNode[] = [];
    for (let c: PressNode = first, p = first.parent; p; c = p, p = p.parent) around.push(...p.children.filter((n) => n !== c));
    for (const n of around) {
      if (n.qid === undefined || n.kind === "view" || sel.includes(n.qid)) continue;
      const b = union(outlines(n.qid, inv));
      if (b) { xs.push(b.x, b.x + b.w / 2, b.x + b.w); ys.push(b.y, b.y + b.h / 2, b.y + b.h); }
    }
    return { box, xs, ys, tol: SNAP_PX * Math.abs(inv.a || 1), m };
  };
  const [guides, setGuides] = useState<{ x?: number; y?: number }>({});

  /** What a click on the element selects: a qid, or with Direct a pointgrid station's own mark (<qid>/<i>). */
  const pickAt = (target: EventTarget | null): string | undefined => {
    const hit = hitNode(target);
    const pick = hit ? pickTarget(hit, tool, isoNode, lockedNodes) : undefined;
    if (!pick?.qid) return undefined;
    const station = tool !== "direct" || !(target instanceof Element) ? undefined
      : pick.kind === "pointgrid" ? stationMark(target, pick.qid) : pick.kind === MAP_BLOCK_TYPE ? townMark(target, pick.qid) : undefined;
    return station ?? pick.qid;
  };

  // Marquee: a drag on empty page selects what its rectangle touches (what a click there would select).
  const marquee = useRef<{ x0: number; y0: number; base: string[]; moved: boolean } | undefined>(undefined);
  const [marqueeBox, setMarqueeBox] = useState<{ x: number; y: number; w: number; h: number }>();
  const pageRect = (x0: number, y0: number, x1: number, y1: number) => {
    const m = svgRoot()?.getScreenCTM?.();
    if (!m) return undefined;
    const inv = m.inverse();
    const a = new DOMPoint(x0, y0).matrixTransform(inv), b = new DOMPoint(x1, y1).matrixTransform(inv);
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
  };
  const marqueePicks = (r: { x: number; y: number; w: number; h: number }): string[] => {
    const svg = svgRoot();
    const m = svg?.getScreenCTM?.();
    if (!svg || !m) return [];
    const inv = m.inverse();
    const candidates = new Set<string>();
    for (const el of Array.from(svg.querySelectorAll(MARK))) {
      const n = nodeOfMark(index, el.getAttribute("data-qid")!);
      const pick = n ? pickTarget(n, tool, isoNode, lockedNodes) : undefined;
      if (pick?.qid !== undefined) candidates.add(pick.qid);
    }
    return [...candidates].filter((q) => outlines(q, inv).some((b) => b.x <= r.x + r.w && b.x + b.w >= r.x && b.y <= r.y + r.h && b.y + b.h >= r.y));
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (busy || e.button !== 0) return;
    host.current?.focus();
    // Move content: a drag on the map pans its parts (background, contours, overlays, towns), saved as its area
    const contentNode = contentFor !== undefined ? index.get(contentFor) : undefined;
    const hitN = contentNode ? hitNode(e.target) : undefined;
    // inside the map's drawn box (any copy), also where another layer lies on top of it
    const insideMap = contentNode !== undefined && elementsOf(contentFor!).some((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    });
    if (contentNode && (insideMap || hitN && (hitN === contentNode || within(hitN, new Set([contentNode]))))) {
      const re = new RegExp(`(^|\\.)${contentFor!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\.\\d+)?\\.`);
      const els = Array.from(host.current?.querySelectorAll(MARK) ?? []).filter((el) => re.test(el.getAttribute("data-qid")!)).map((el) => ({ el, base: el.getAttribute("transform") }));
      pan.current = { x: e.clientX, y: e.clientY, moved: false, els };
      setHover(undefined);
      e.currentTarget.setPointerCapture?.(e.pointerId);
      return;
    }
    const q = pickAt(e.target);
    if (q === undefined) {
      if (!e.shiftKey) setSelected([]);
      marquee.current = { x0: e.clientX, y0: e.clientY, base: e.shiftKey ? selectedRef.current : [], moved: false };
      setHover(undefined);
      e.currentTarget.setPointerCapture?.(e.pointerId);
      return;
    }
    const cur = selectedRef.current;
    let next = cur;
    if (e.shiftKey) next = cur.includes(q) ? cur.filter((s) => s !== q) : [...cur, q];
    else if (!cur.includes(q)) next = [q];
    setSelected(next);
    if (!next.includes(q)) return;
    const els = next.flatMap((s) => elementsOf(s)).map((el) => ({ el, base: el.getAttribute("transform") }));
    const snap = snapTargets(next);
    drag.current = { x: e.clientX, y: e.clientY, dx: 0, dy: 0, moved: false, els, ...(snap ? { snap } : {}) };
    setHover(undefined);
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const pc = pan.current;
    if (pc) {
      const sx = e.clientX - pc.x, sy = e.clientY - pc.y;
      if (!pc.moved && Math.hypot(sx, sy) < 3) return;
      pc.moved = true;
      for (const { el, base } of pc.els) {
        const p = el.parentElement as unknown as SVGGraphicsElement | null;
        const [ux, uy] = p ? toUserVector(p, sx, sy) : [sx, sy];
        el.setAttribute("transform", `translate(${ux},${uy})${base ? ` ${base}` : ""}`);
      }
      return;
    }
    const mq = marquee.current;
    if (mq) {
      if (!mq.moved && Math.hypot(e.clientX - mq.x0, e.clientY - mq.y0) < 3) return;
      mq.moved = true;
      setMarqueeBox(pageRect(mq.x0, mq.y0, e.clientX, e.clientY));
      return;
    }
    const d = drag.current;
    if (!d) {
      const q = pickAt(e.target);
      hoverAt.current = e.target instanceof Element ? e.target : undefined;
      setHoverMark(q === undefined ? undefined : (e.target instanceof Element ? e.target.closest(MARK)?.getAttribute("data-qid") ?? undefined : undefined));
      if (q !== hover) setHover(q);
      return;
    }
    let sx = e.clientX - d.x, sy = e.clientY - d.y;
    if (!d.moved && Math.hypot(sx, sy) < 3) return;
    d.moved = true;
    // snapped in page units (Alt: freely), then back to screen pixels
    const sn = d.snap;
    if (sn && !e.altKey) {
      const inv = sn.m.inverse();
      const r = snapDelta(sn.box, inv.a * sx + inv.c * sy, inv.b * sx + inv.d * sy, sn.xs, sn.ys, sn.tol);
      sx = sn.m.a * r.dx + sn.m.c * r.dy; sy = sn.m.b * r.dx + sn.m.d * r.dy;
      setGuides({ ...(r.gx !== undefined ? { x: r.gx } : {}), ...(r.gy !== undefined ? { y: r.gy } : {}) });
    } else setGuides({});
    const first = d.els[0]?.el.parentElement as unknown as SVGGraphicsElement | undefined;
    [d.dx, d.dy] = first ? toUserVector(first, sx, sy) : [sx, sy];
    for (const { el, base } of d.els) {
      const p = el.parentElement as unknown as SVGGraphicsElement | null;
      const [ux, uy] = p ? toUserVector(p, sx, sy) : [sx, sy];
      el.setAttribute("transform", `translate(${ux},${uy})${base ? ` ${base}` : ""}`);
    }
    setBoxes([]);
  };

  const onPointerUp = (e?: PointerEvent<HTMLDivElement>) => {
    const pc = pan.current;
    if (pc) {
      pan.current = undefined;
      const n = contentFor !== undefined ? index.get(contentFor) : undefined;
      const v = n ? valueOf(n) : undefined;
      if (!pc.moved || !e || !n || v === null || typeof v !== "object" || Array.isArray(v)) return;
      // the drag in the map's own units (the block's coordinates)
      const blockEl = Array.from(host.current?.querySelectorAll(MARK) ?? []).find((el) => el.getAttribute("data-qid") === contentFor) as SVGGraphicsElement | undefined;
      const [ux, uy] = blockEl ? toUserVector(blockEl, e.clientX - pc.x, e.clientY - pc.y) : [e.clientX - pc.x, e.clientY - pc.y];
      const area = areaOf(v, typeof blocks === "object" ? blocks : undefined);
      const r = area ? moveArea(area, { pan: [ux, uy] }, typeof v.width === "number" ? v.width : 0, typeof v.height === "number" ? v.height : 0) : { problem: "The map has no area to move" };
      if (typeof r.problem === "string") {
        for (const { el, base } of pc.els) { if (base === null) el.removeAttribute("transform"); else el.setAttribute("transform", base); }
        notify({ kind: "error", text: r.problem });
        return;
      }
      void save({ ok: true, edits: [{ op: "set", path: [...n.path, "area"], value: r }] }, `Move the content of ${contentFor}`);
      return;
    }
    const mq = marquee.current;
    if (mq) {
      marquee.current = undefined;
      setMarqueeBox(undefined);
      const r = mq.moved && e ? pageRect(mq.x0, mq.y0, e.clientX, e.clientY) : undefined;
      if (r) setSelected([...new Set([...mq.base, ...marqueePicks(r)])]);
      return;
    }
    const d = drag.current;
    drag.current = undefined;
    setGuides({});
    if (!d?.moved) return;
    const dx = Math.round(d.dx * 10) / 10, dy = Math.round(d.dy * 10) / 10;
    void save(moveEdits(root ?? null, selected, dx, dy), selected.length === 1 ? `Move ${selected[0]}` : `Move ${selected.length} items`).then((ok) => {
      if (ok) return;
      for (const { el, base } of d.els) { if (base === null) el.removeAttribute("transform"); else el.setAttribute("transform", base); }
      measure();
    });
  };

  const onDoubleClick = (e: MouseEvent<HTMLDivElement>) => {
    const hit = hitNode(e.target);
    if (!hit) { setIsolation(undefined); return; }
    const pick = pickTarget(hit, "select", isoNode, lockedNodes);
    if (pick?.group && pick.qid) { setIsolation(pick.qid); setSelected([]); }
    else if (!pick && isoNode) setIsolation(undefined);
  };

  const group = () => { if (selected.length > 0) void save(groupEdits(root ?? null, selected), "Group").then((ok) => { if (ok) setSelected([]); }); };
  const duplicate = async () => {
    if (selected.length !== 1) return;
    const r = duplicateEdits(root ?? null, selected[0]!);
    if (await save(r, `Duplicate ${selected[0]}`) && r.ok && r.qid) setSelected([r.qid]);
  };
  // Repeat: two copies of the selection side by side, a little apart; the form then sets the times and the grid.
  const repeat = () => {
    if (selected.length === 0) return;
    const own = boxes.filter((b) => selected.includes(b.qid));
    const width = own.length ? Math.max(...own.map((b) => b.x + b.w)) - Math.min(...own.map((b) => b.x)) : 0;
    const r = repeatEdits(root ?? null, selected, Math.round(width + 5));
    void save(r, selected.length === 1 ? `Repeat ${selected[0]}` : `Repeat ${selected.length} layers`).then((ok) => {
      const q = ok && r.ok ? (r.edits.at(-1) as { value?: { qid?: string } }).value?.qid : undefined;
      if (q) setSelected([q]);
    });
  };
  // Align and distribute: each item's box on the page (all its copies together); the page's move of each item in its
  // parent's units; one edit for all.
  const align = (how: AlignHow, what: string) => {
    const svg = svgRoot();
    const rootM = svg && typeof svg.getScreenCTM === "function" ? svg.getScreenCTM() : null;
    if (!svg || !rootM || selected.length === 0) return;
    const inv = rootM.inverse();
    const items = selected.map((q) => {
      const bs = outlines(q, inv);
      if (bs.length === 0) return undefined;
      const x = Math.min(...bs.map((b) => b.x)), y = Math.min(...bs.map((b) => b.y));
      return { qid: q, x, y, w: Math.max(...bs.map((b) => b.x + b.w)) - x, h: Math.max(...bs.map((b) => b.y + b.h)) - y };
    });
    const missing = selected.filter((_, i) => !items[i]);
    if (missing.length) { notify({ kind: "error", text: `${missing.join(", ")} is not drawn on the page: nothing to align` }); return; }
    const vb = svg.viewBox?.baseVal;
    const page = vb && vb.width > 0 ? { x: vb.x, y: vb.y, w: vb.width, h: vb.height } : { x: 0, y: 0, w: natural, h: natural };
    const d = alignDeltas(items as { qid: string; x: number; y: number; w: number; h: number }[], how, page);
    const edits: JsonEdit[] = [];
    const shown: [Element, number, number][] = [];
    for (const q of selected) {
      const [px, py] = d[q] ?? [0, 0];
      if (px === 0 && py === 0) continue;
      const els = elementsOf(q);
      // the page vector on screen, then in the user units of the item's parent
      const sx = rootM.a * px + rootM.c * py, sy = rootM.b * px + rootM.d * py;
      const parent = els[0]?.parentElement as unknown as SVGGraphicsElement | null;
      const [ux, uy] = parent ? toUserVector(parent, sx, sy) : [px, py];
      const r = moveEdits(root ?? null, [q], Math.round(ux * 10) / 10, Math.round(uy * 10) / 10);
      if (!r.ok) { notify({ kind: "error", text: r.reason }); return; }
      edits.push(...r.edits);
      for (const el of els) shown.push([el, ux, uy]);
    }
    if (edits.length === 0) { notify({ kind: "note", text: "Already in place" }); return; }
    // shown at once; the page is rendered again once the server has the file
    for (const [el, ux, uy] of shown) el.setAttribute("transform", `translate(${ux},${uy})${el.getAttribute("transform") ? ` ${el.getAttribute("transform")}` : ""}`);
    measure();
    void save({ ok: true, edits }, what);
  };
  const ALIGN: [AlignHow, string][] = [
    ["left", "Align left"], ["hcenter", "Align centres"], ["right", "Align right"],
    ["top", "Align top"], ["vcenter", "Align middles"], ["bottom", "Align bottom"],
    ["hdistribute", "Distribute horizontally"], ["vdistribute", "Distribute vertically"],
  ];

  // The stacking order: later layers are drawn on top.
  const ARRANGE: [StackHow, string][] = [["front", "Bring to front"], ["forward", "Bring forward"], ["backward", "Send backward"], ["back", "Send to back"]];
  const arrange = (how: StackHow) => {
    if (selected.length === 0) return;
    const r = stackEdits(root ?? null, [...new Set(selected.map((q) => q.replace(/\/\d+$/, "")))], how);
    if (!r.ok) { notify({ kind: "error", text: r.reason }); return; }
    if (r.edits.length === 0) { notify({ kind: "note", text: "Already there" }); return; }
    const who = selected.length === 1 ? selected[0] : `${selected.length} items`;
    void save(r, { front: `Bring ${who} to front`, forward: `Bring ${who} forward`, backward: `Send ${who} backward`, back: `Send ${who} to back` }[how]);
  };

  // Copy and paste: the layers' JSON kept in this browser, pasted into this product or another one.
  const CLIP = "slayer.press.clipboard";
  const copy = () => {
    const layers = selected.map((q) => index.get(q)).filter((n): n is PressNode => n !== undefined && n.kind !== "view").map(valueOf)
      .filter((v): v is { [k: string]: JsonValue } => v !== null && typeof v === "object" && !Array.isArray(v));
    if (layers.length === 0) { notify({ kind: "note", text: "Select layers written in this product to copy them" }); return; }
    try { localStorage.setItem(CLIP, JSON.stringify({ from: file, layers })); } catch { notify({ kind: "error", text: "This browser does not keep copies" }); return; }
    notify({ kind: "note", text: `Copied ${layers.length === 1 ? String(layers[0]!.qid ?? "a layer") : `${layers.length} layers`}` });
  };
  const paste = async () => {
    let clip: { from?: string; layers?: unknown } | undefined;
    try { clip = JSON.parse(localStorage.getItem(CLIP) ?? "null") as typeof clip; } catch { clip = undefined; }
    const layers = Array.isArray(clip?.layers) ? (clip!.layers as { [k: string]: JsonValue }[]).filter((l) => l !== null && typeof l === "object" && !Array.isArray(l)) : [];
    if (layers.length === 0) { notify({ kind: "note", text: "Nothing copied yet: select layers and press Ctrl-C" }); return; }
    // a copy of this product's own layers goes a little apart, so the original stays visible
    const ready = pasteLayers(root ?? null, layers, clip?.from === file ? [10, 10] : [0, 0]) as { [k: string]: JsonValue }[];
    let where = placeNew().where as { into?: string; after?: string };
    let cur: JsonValue = root ?? null;
    const edits: JsonEdit[] = [];
    const qids: string[] = [];
    for (const l of ready) {
      const r = insertLayerEdits(cur, l, where);
      if (!r.ok) { notify({ kind: "error", text: r.reason }); return; }
      edits.push(...r.edits);
      const applied = applyJsonEdits(JSON.stringify(cur), r.edits);
      if (!applied.ok) { notify({ kind: "error", text: applied.reason }); return; }
      cur = JSON.parse(applied.text) as JsonValue;
      if (typeof l.qid === "string") { qids.push(l.qid); if (where.into === undefined) where = { after: l.qid }; }
    }
    if (await save({ ok: true, edits }, `Paste ${qids.length === 1 ? qids[0] : `${qids.length} layers`}`)) setSelected(qids);
  };

  // The print file as the server makes it, at the canvas's times. The tab is opened at the click (no popup block).
  const printProof = async () => {
    const tab = window.open("", "_blank");
    const iso = (t: string) => t.replace(/T(\d{2}:\d{2})Z$/, "T$1:00Z");
    const params: Record<string, string> = { product: file, format: "pdf" };
    if (time !== "") params.time = iso(time);
    if (runtimeF.value !== "") params.runtime = iso(runtimeF.value);
    if (dayshiftF.value !== "") params.dayshift = dayshiftF.value;
    const r = await getBlob("/api/preview/map", params).catch((e: unknown) => ({ ok: false as const, status: 0, body: { text: e instanceof Error ? e.message : String(e) } }));
    if (!r.ok) {
      tab?.close();
      const b = r.body as { error?: string; text?: string } | undefined;
      notify({ kind: "error", text: `The print file could not be made: ${b?.text ?? b?.error ?? r.status}` });
      return;
    }
    if (!tab) { notify({ kind: "note", text: "The browser blocked the new tab: allow pop-ups for Slayer to see the print file" }); return; }
    tab.location.href = URL.createObjectURL(r.value);
  };

  // A region and the map's edits in one save (press regional maps design)
  const saveRegion = async (s: RegionSave): Promise<boolean> => {
    setBusy(true);
    try {
      const edits = [...s.files, ...(s.product.length ? [{ file, baseHash: hashRef.current, json: s.product }] : [])];
      const out = await saveBatch({ edits, label: s.label });
      if (out.kind === "saved") {
        const h = out.response.files.find((f) => f.file === file)?.hash;
        if (h) hashRef.current = h;
        await onSaved();
        return true;
      }
      notify({ kind: "error", text: out.kind === "conflict" ? "A file changed meanwhile; it was read again, try once more." : out.kind === "refused" ? out.reason : out.message });
      if (out.kind === "conflict") await onSaved();
      return false;
    } finally { setBusy(false); }
  };

  const ungroup = () => {
    const g = selected.length === 1 ? index.get(selected[0]!) : undefined;
    if (!g?.group) { notify({ kind: "note", text: "Select one group to ungroup" }); return; }
    void save(ungroupEdits(root ?? null, g.qid!), `Ungroup ${g.qid}`).then((ok) => { if (ok) setSelected(g.children.map((c) => c.qid).filter((q): q is string => q !== undefined)); });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (busy) return;
    const mod = e.ctrlKey || e.metaKey;
    const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (arrows[e.key] && selected.length > 0) {
      e.preventDefault();
      const k = e.shiftKey ? 10 : 1;
      const [ax, ay] = arrows[e.key]!;
      // Shown at once; the page is rendered again once the server has the file.
      const r = moveEdits(root ?? null, selected, ax * k, ay * k);
      if (r.ok) for (const q of selected) for (const el of elementsOf(q)) el.setAttribute("transform", `translate(${ax * k},${ay * k})${el.getAttribute("transform") ? ` ${el.getAttribute("transform")}` : ""}`);
      void save(r, `Move ${selected.length === 1 ? selected[0] : `${selected.length} items`}`);
    } else if (mod && (e.code === "BracketRight" || e.code === "BracketLeft" || "[]{}".includes(e.key) && e.key !== "")) {
      e.preventDefault();
      const fwd = e.code === "BracketRight" || e.key === "]" || e.key === "}";
      arrange(fwd ? (e.shiftKey ? "front" : "forward") : (e.shiftKey ? "back" : "backward"));
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === "c") {
      e.preventDefault();
      copy();
    } else if (mod && !e.shiftKey && e.key.toLowerCase() === "v") {
      e.preventDefault();
      void paste();
    } else if (mod && e.key.toLowerCase() === "d") {
      e.preventDefault();
      void duplicate();
    } else if (mod && e.key.toLowerCase() === "g") {
      e.preventDefault();
      if (e.shiftKey) ungroup(); else group();
    } else if (e.key === "Escape") {
      if (isolation !== undefined) setIsolation(undefined); else setSelected([]);
    } else if (!mod && e.key.toLowerCase() === "v") setTool("select");
    else if (!mod && e.key.toLowerCase() === "a") setTool("direct");
  };

  // Add layer: into the group being edited, else right after the one selected layer, else on top of the first view.
  // It is placed below the layer it follows (the selected one, else the last of the group or view), measured on
  // the rendered page in that layer's own coordinates; an image first asks for its symbol.
  const [picking, setPicking] = useState(false);
  const below = (qid: string | undefined): [number, number] | undefined => {
    const el = qid ? elementsOf(qid)[0] as SVGGraphicsElement | undefined : undefined;
    const parent = el?.parentElement as unknown as SVGGraphicsElement | null | undefined;
    const svg = svgRoot();
    if (!el || !parent || !svg || typeof el.getBBox !== "function" || typeof el.getScreenCTM !== "function" || typeof parent.getScreenCTM !== "function") return undefined;
    let b: DOMRect;
    try { b = el.getBBox(); } catch { return undefined; }
    const m = el.getScreenCTM(), pm = parent.getScreenCTM();
    if (!m || !pm || b.width <= 0 || b.height <= 0) return undefined;
    // a layer nearly as tall as the page (the paper, a background) is no place to put the next one below
    const pageH = svg.getBoundingClientRect().height;
    if (pageH > 0 && b.height * Math.abs(m.d) >= 0.8 * pageH) return undefined;
    const t = pm.inverse().multiply(m);
    const pts = [[b.x, b.y], [b.x + b.width, b.y + b.height]].map(([x, y]) => new DOMPoint(x, y).matrixTransform(t));
    const r = (n: number) => Math.round(n * 10) / 10;
    return [r(Math.min(pts[0]!.x, pts[1]!.x)), r(Math.max(pts[0]!.y, pts[1]!.y) + 6)];
  };
  const addLayer = async (kind: NewLayerKind, symbol?: string) => {
    if (kind === "image" && symbol === undefined) {
      if (!customerOf(file)) { notify({ kind: "error", text: "An image takes a symbol of a Dali customer; this product is not in one" }); return; }
      setPicking(true);
      return;
    }
    const { where, at } = placeNew();
    const r = addLayerEdits(root ?? null, kind, where, at, symbol);
    if (await save(r, `Add ${NEW_LAYER_LABELS[kind].toLowerCase()}${r.ok && r.qid ? ` ${r.qid}` : ""}`) && r.ok && r.qid) setSelected([r.qid]);
  };
  /** Where a new layer or block goes and its top left corner (below the layer it follows). */
  const placeNew = () => {
    const one = selected.length === 1 ? index.get(selected[0]!) : undefined;
    const where = isolation !== undefined ? { into: isolation } : one?.qid !== undefined ? { after: one.qid } : {};
    const container = isolation !== undefined ? index.get(isolation) : tree.find((n) => n.kind === "view" && !n.include);
    const anchor = one?.qid ?? [...(container?.children ?? [])].reverse().find((c) => c.qid !== undefined)?.qid;
    // a component just inserted is not drawn yet: the next one goes below it by its known size
    const last = lastPlaced.current;
    const fallback: [number, number] = anchor !== undefined && last?.qid === anchor ? [last.x, last.bottom] : [20, 20];
    return { where, at: below(anchor) ?? fallback };
  };
  const lastPlaced = useRef<{ qid: string; x: number; bottom: number }>(undefined);

  // Blocks (press blocks design 2026-11-26): what the customer's blocks can name, for the dialog and the forms.
  const [addingBlock, setAddingBlock] = useState(false);
  const [cataloguing, setCataloguing] = useState(false);
  const blocks = usePressBlocks(customerOf(file), refresh);

  // Suggestions A: the page as drawn, quietly after each render, with the server's fonts when they can be loaded.
  const suggestions = useEditorSuggestions();
  const report = suggestions?.report;
  const quietLayout = useQuiet(800);
  useEffect(() => {
    if (!report) return;
    if (svgText === undefined) { report("layout", []); return; }
    quietLayout(() => {
      const s = svgRoot();
      if (!s) return;
      void loadServerFonts(pageFamilies(s)).then((missing) => {
        const now = svgRoot();
        const areas = typeof blocks === "object" ? blocks.areas : undefined;
        if (now) report("layout", analyseLayout({ svg: now, root: root ?? null, index, approximateText: missing.length > 0, ...(areas ? { areas } : {}) }));
      });
    });
  }, [svgText, root, index, report, quietLayout, blocks]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => report?.("layout", []), [report]);

  // Suggestions B: probe renders from the panel (a temporary variant through the preview, never saved).
  const setTools = suggestions?.setTools;
  const [probing, setProbing] = useState<string>();
  const targets = useMemo(() => contourTargets(root ?? null, resolved), [root, resolved]);
  const probe = useCallback(async (which: "coverage" | "extremes" | "size") => {
    if (!report || !resolved) return;
    const sel = selected.map((q) => targets.find((t) => t.qid === q || t.group === q)).find((t) => t !== undefined);
    const t = sel ?? targets[0];
    if (!t) return;
    setProbing(which);
    try {
      const iso = (x: string) => x.replace(/T(\d{2}:\d{2})Z$/, "T$1:00Z");
      const params: Record<string, string> = { product: file, format: "svg", qid: "1" };
      if (time !== "") params.time = iso(time);
      if (runtimeF.value !== "") params.runtime = iso(runtimeF.value);
      if (dayshiftF.value !== "") params.dayshift = dayshiftF.value;
      let subst: { [k: string]: JsonValue } | undefined;
      let cov: ReturnType<typeof coverageBands>;
      if (which === "coverage") {
        cov = coverageBands(t);
        if (!cov) { report(`probe:${which}`, [{ id: `coverage:${t.group}:limits`, kind: "coverage", group: t.group, path: t.path, basis: "computed", title: "The scale has too few limits to test" }]); return; }
        subst = substitutionsFor(t, resolved, t.kind === "weathermap" ? { isobands: cov.bands, css: null, isolines: null, labels: null } : { isobands: cov.bands, css: null });
      } else if (which === "extremes") {
        subst = substitutionsFor(t, resolved, t.kind === "weathermap" ? { smoothing: (() => { const sm = t.resolved.smoothing; return isObjValue(sm) && isObjValue(sm.filter) ? { filter: sm.filter } : null; })() } : { smoother: null });
      } else {
        if (t.kind !== "weathermap") { report(`probe:${which}`, []); return; }
        const block = (valueAtPath(resolved, t.path.slice(0, -2)) ?? {}) as { [k: string]: JsonValue };
        const w = typeof block.width === "number" ? block.width : undefined, h = typeof block.height === "number" ? block.height : undefined;
        if (w === undefined || h === undefined) return;
        subst = { [`${t.qid}.width`]: w * 2, [`${t.qid}.height`]: h * 2 };
      }
      const r = await getText("/api/preview/map", { ...params, subst: JSON.stringify(subst) });
      if (!r.ok) {
        const b = r.body as { text?: string; error?: string } | undefined;
        report(`probe:${which}`, [{ id: `${which}:${t.group}:failed`, kind: which, group: t.group, path: t.path, basis: "computed", title: "The probe could not be drawn", detail: b?.text ?? b?.error ?? `status ${r.status}` }]);
        return;
      }
      if (which === "coverage") report(`probe:${which}`, coverageFindings(t, classAreas(r.value, t.mark), cov!));
      else if (which === "extremes") report(`probe:${which}`, extremesFindings(t, classAreas(svgText ?? "", t.mark), classAreas(r.value, t.mark)));
      else report(`probe:${which}`, sizeFindings(t, r.value, 2));
    } finally { setProbing(undefined); }
  }, [report, resolved, targets, selected, file, time, runtimeF.value, dayshiftF.value, svgText]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!setTools) return;
    if (!resolved || targets.length === 0) { setTools("probes", []); return; }
    const what = selected.map((q) => targets.find((t) => t.qid === q || t.group === q)).find((t) => t !== undefined)?.group ?? targets[0]!.group;
    const smoothed = targets.some((t) => (t.kind === "weathermap" ? t.resolved.smoothing !== undefined && t.resolved.smoothing !== "none" : t.resolved.smoother !== undefined));
    setTools("probes", [
      { id: "coverage", label: "Check data coverage…", title: `Draws ${what} with 40 narrow test bands: where the data falls against the scale`, busy: probing === "coverage", run: () => probe("coverage") },
      ...(smoothed ? [{ id: "extremes", label: "Check for lost extremes…", title: `Draws ${what} without its grid smoother and compares the bands`, busy: probing === "extremes", run: () => probe("extremes") }] : []),
      ...(targets.some((t) => t.kind === "weathermap") ? [{ id: "size", label: "Check at double size…", title: `Draws the map of ${what} twice as large and checks the contours`, busy: probing === "size", run: () => probe("size") }] : []),
    ]);
  }, [setTools, targets, resolved, probing, probe, selected]);
  useEffect(() => () => { setTools?.("probes", []); for (const w of ["coverage", "extremes", "size"]) report?.(`probe:${w}`, []); }, [setTools, report]);

  const addBlock = async (c: BlockChoice) => {
    setAddingBlock(false);
    const { where, at } = placeNew();
    const [x, y] = at;
    const r = c.kind === "map"
      ? addBlockEdits(root ?? null, "map", where, (q) => newMap(q, x, y, { towns: c.towns, ...(c.area ? { area: c.area } : {}), ...(c.symbols ? { symbols: c.symbols } : {}), ...(c.contour ? { contours: [c.contour] } : {}) }))
      : addBlockEdits(root ?? null, "superblock", where, (q) => newSuperblock(q, x, y, c.definition), c.definition.replace(/[^\w-]/g, "_"));
    const what = c.kind === "map" ? (c.contour && c.towns ? "weather map with contours" : c.contour ? "contour map" : "weather map") : `superblock ${c.definition}`;
    if (await save(r, `Add ${what}${r.ok && r.qid ? ` ${r.qid}` : ""}`) && r.ok && r.qid) setSelected([r.qid]);
  };

  /** A component of the catalogue: a copy inserted as a new layer (group) and selected. */
  const addFromCatalogue = async (item: CatalogItem) => {
    setCataloguing(false);
    const { where, at } = placeNew();
    const qid = unusedQid(root ?? null, item.base);
    const r = insertLayerEdits(root ?? null, item.make(qid, at[0], at[1]), where);
    if (await save(r, `Add ${item.title} ${qid}`) && r.ok) {
      lastPlaced.current = { qid, x: at[0], bottom: Math.round((at[1] + item.size[1] + 8) * 10) / 10 };
      setSelected([qid]);
    }
  };

  const toggle = (set: Set<string>, q: string, put: (s: Set<string>) => void) => { const s = new Set(set); if (s.has(q)) s.delete(q); else s.add(q); put(s); };
  const selectFromList = (n: PressNode, extend: boolean) => {
    if (!n.qid || n.kind === "view" || within(n, lockedNodes)) return;
    const q = n.qid;
    setSelected((s) => (extend ? (s.includes(q) ? s.filter((x) => x !== q) : [...s, q]) : [q]));
  };

  /** The panel: the one selected layer, else the product's press block. */
  const properties = () => {
    const edit = (edits: JsonEdit[], label: string) => { void save({ ok: true, edits }, label); };
    if (selected.length > 1) return <p className="note">{selected.length} items selected</p>;
    const st = selected.length === 1 ? stationOf(root ?? null, selected[0]!) : undefined;
    if (st) {
      const lp = [...st.node.path, st.list, st.index];
      const loc = valueOf({ ...st.node, path: lp });
      const name = loc !== null && typeof loc === "object" && !Array.isArray(loc) && typeof loc.name === "string" ? loc.name : `#${st.index}`;
      const town = st.list === "towns";
      // a town: a location of the weather map, moved by its own dx, dy (press-layers.md 8.5)
      const settings = town ? [...structSettings("Press pointgrid locations"),
        { name: "dx", type: "number", doc: "Moves the town's drawn position right, in page units (negative: left)." },
        { name: "dy", type: "number", doc: "Moves the town's drawn position down, in page units (negative: up)." }] : structSettings("Press pointgrid locations");
      return <PressProperties key={selected[0]} title={`${name} (${town ? "town" : "station"} ${st.index} of ${st.node.qid})`} value={loc} path={lp} settings={settings} onEdit={edit} />;
    }
    const n = selected.length === 1 ? index.get(selected[0]!) : undefined;
    if (!n) {
      const press = root !== null && typeof root === "object" && !Array.isArray(root) ? root.press : undefined;
      const settingsFile = press !== null && typeof press === "object" && !Array.isArray(press) && typeof press.settings === "string" ? press.settings : undefined;
      return (
        <>
          <DataSources root={resolved ?? root} failing={problem ? /producer '([^']+)'/.exec(problem)?.[1] : undefined} onPick={(q) => setSelected([q])} />
          {advanced && <PressProperties title="Press settings" value={press} path={["press"]} settings={pressBlockSettings()} fold={{ id: "press-settings", defaultOpen: false }} onEdit={edit} />}
          {settingsFile !== undefined
            ? <PressSettingsFile productFile={file} setting={settingsFile} notify={notify} />
            : advanced && <p className="note">Set <code>settings</code> above (e.g. press/settings.json) to keep customer switches such as snow_season.</p>}
          {advanced && press !== null && typeof press === "object" && !Array.isArray(press) && typeof press.palette === "string" && press.palette !== ""
            && <PressPalette productFile={file} palette={press.palette} svgText={svgText} notify={notify} />}
          <PressTemplate root={root} onEdit={edit} />
          {customerOf(file) && <p className="press-links">
            <a href={formatRoute({ view: "press-locations", customer: customerOf(file)! })}>Locations of all {customerOf(file)} press products</a>
            {" · "}<a href={formatRoute({ view: "press-symbols", customer: customerOf(file)! })}>Symbol sets of {customerOf(file)}</a>
            {" · "}<a href={formatRoute({ view: "press-browse", customer: customerOf(file)! })}>Browse press products</a>
            {" · "}<a href={formatRoute({ view: "press-new", customer: customerOf(file)! })}>New press product</a>
          </p>}
        </>
      );
    }
    const v = valueOf(n);
    const obj = v !== null && typeof v === "object" && !Array.isArray(v) ? v : undefined;
    const type = n.kind === "view" ? undefined : obj && typeof obj.layer_type === "string" ? obj.layer_type : "tag";
    let settings = type === undefined ? structSettings("Press condition").length ? [{ name: "condition", type: "Press condition", doc: "The view is generated only when this holds." }] : [] : panelSettings(type);
    // A shaped textblock: the polygon replaces x, y and width; shown only when the file still has them.
    if (type === "textblock" && shapeOf(obj)) settings = settings
      .filter((d) => !["x", "y", "width"].includes(d.name) || Object.hasOwn(obj!, d.name))
      .map((d) => (["x", "y", "width"].includes(d.name) ? { ...d, doc: `Ignored: the shape sets the position and the line widths. ${d.doc}` } : d));
    // the layer's name (qid): renamed with everything in the product naming it
    const rename = (to: string): string | undefined => {
      const from = n.qid!;
      const r = renameEdits(root ?? null, from, to.trim());
      if (!r.ok) return r.reason;
      if (r.edits.length === 0) return undefined;
      void save(r, `Rename ${from} to ${to.trim()}`).then((ok) => {
        if (!ok) return;
        setSelected((s) => s.map((q) => (q === from ? to.trim() : q)));
        setIsolation((g) => (g === from ? to.trim() : g));
      });
      return undefined;
    };
    const nameRow = obj && n.kind !== "view" && n.qid !== undefined
      ? <div className="press-block-row press-name-row" title="The layer's name (qid): template fields and the settings of repeat copies naming it follow">
          <label>Name <Field key={n.qid} label="Name" value={n.qid} size={24} onApply={rename} /></label></div>
      : null;
    let all = <PressProperties key={n.qid} title={`${n.qid} (${type ?? "view"})`} value={v} path={n.path} settings={settings}
      {...(obj ? {} : { readOnly: "Included from another file: edit it there." })} onEdit={edit} />;
    // A text block without a shape: its box can become a polygon to drag on the canvas.
    if (type === "textblock" && obj && !shapeOf(obj) && obj.shape === undefined) {
      const shapeIt = () => {
        const el = elementsOf(n.qid!)[0] as SVGGraphicsElement | undefined;
        let h = 0;
        try { h = el && typeof el.getBBox === "function" ? el.getBBox().height : 0; } catch { h = 0; }
        void save(makeShapeEdits(root ?? null, n.qid!, h > 0 ? h * 1.5 : 60), `Shape ${n.qid}`);
      };
      all = <>{all}<p><button disabled={busy} title="Turn the text box into a polygon whose corners you drag on the page; the lines follow its edges" onClick={shapeIt}>Shape the text</button></p></>;
    }
    // A block: its form first, then all its settings.
    const dto = typeof blocks === "object" ? blocks : undefined;
    const form = !obj ? undefined : type === MAP_BLOCK_TYPE ? <WeathermapForm obj={obj} path={n.path} blocks={dto} onEdit={edit} {...(customerOf(file) ? { onRegion: () => setRegionFor(n.qid) } : {})}
        {...(n.qid !== undefined ? { content: { on: contentFor === n.qid, toggle: () => setContentFor((c) => (c === n.qid ? undefined : n.qid)) } } : {})} />
      : type === "superblock" ? <SuperblockForm obj={obj} path={n.path} blocks={dto} onEdit={edit} />
      : type === "table" ? <TableForm obj={obj} path={n.path} blocks={dto} onEdit={edit}
        onCreate={(f, text, edits, label) => { void save({ ok: true, edits }, label, { file: f, text }); }} />
      : type === "chart" ? <ChartForm obj={obj} path={n.path} root={root ?? undefined} onEdit={edit} />
      : type === "repeat" ? <RepeatForm obj={obj} path={n.path} onEdit={edit} qidTaken={n.qid !== undefined && repeatQidClashes(root ?? null).includes(n.qid)} outer={enclosingCopies(root ?? null, n)} /> : undefined;
    // Simple: a block's form, else the settings that are template fields (the starred ones)
    if (!advanced) {
      if (form) return <>{form}{typeof blocks === "string" && <p className="note">{blocks}</p>}</>;
      const fieldPaths = templateFields(root ?? null).map((f) => f.path).filter((p): p is (string | number)[] => p !== undefined);
      const exposed = settings.filter((d) => fieldPaths.some((p) => p.length > n.path.length && n.path.every((k, i) => p[i] === k) && p[n.path.length] === d.name));
      if (exposed.length === 0) return <p className="note">No template fields in {n.qid ?? "this layer"}: tick Advanced to see all its settings.</p>;
      return <PressProperties key={n.qid} title={`${n.qid} (${type ?? "view"})`} value={v} path={n.path} settings={exposed} only onEdit={edit} />;
    }
    // A layer inside a repeat: drawn once per copy; what it says of times is the first copy's.
    let inRepeat: PressNode | undefined;
    for (let p = n.parent; p && !inRepeat; p = p.parent) if (p.kind === "repeat") inRepeat = p;
    // Effects: filters (halos, text boxes, ...), stroked text, line styles, masks and clip paths
    if (obj && n.kind !== "view") all = <>{all}<Fold id="press-effects" title="Effects" defaultOpen={false}>
      <EffectsGroup product={file} layerType={type} attributes={obj.attributes} path={n.path} root={resolved ?? root} fileRoot={root}
        disabled={busy} onEdit={(e, l, c) => { void save({ ok: true, edits: e }, l, c); }} /></Fold></>;
    if (inRepeat) all = <><p className="note">Inside the repeat {inRepeat.qid}: drawn once per copy. Its times are those of the first copy; the other copies move them. Settings of single copies are in the repeat's form.</p>{all}</>;
    // A text block or a time text: its font above all its settings.
    if (!form && obj && (type === "textblock" || type === "timetext" || type === "extreme"))
      return <>{nameRow}<section className="press-block-form" aria-label="Text"><FontRow obj={obj} path={n.path} onEdit={edit} {...(type === "textblock" ? { defaultSize: "10px" } : {})} />
        {type === "extreme" && <DataRow obj={obj} path={n.path} onEdit={edit} label="Extreme data" />}</section>{all}</>;
    if (!form) return <>{nameRow}{all}</>;
    return <>{nameRow}{form}{typeof blocks === "string" && <p className="note">{blocks}</p>}<details className="press-block-all"><summary>All settings</summary>{all}</details></>;
  };
  const valueOf = (n: PressNode): JsonValue | undefined => n.path.reduce<JsonValue | undefined>((c, k) => (c !== null && typeof c === "object" ? (c as Record<string | number, JsonValue>)[k] : undefined), root ?? undefined);

  // Resizing: one chart, image or textblock; the corner handle changes width/height (an image keeps its proportions
  // unless Shift is held; a textblock has only a wrap width).
  const resizeNode = selected.length === 1 ? index.get(selected[0]!) : undefined;
  // a shaped textblock has no wrap width: its polygon sets the line widths
  const resizable = resizeNode !== undefined && RESIZABLE[resizeNode.kind] !== undefined && !shapeOf(valueOf(resizeNode)) && !busy;
  const startResize = (e: PointerEvent<SVGRectElement>, box: { x: number; y: number; w: number; h: number }) => {
    const n = resizeNode!, el = elementsOf(n.qid!)[0];
    const v = valueOf(n);
    const o = v !== null && typeof v === "object" && !Array.isArray(v) ? v : {};
    const parent = el?.parentElement as unknown as SVGGraphicsElement | undefined;
    const base = { w: typeof o.width === "number" ? o.width : box.w, h: typeof o.height === "number" ? o.height : box.h };
    const start = { x: e.clientX, y: e.clientY };
    const sizeAt = (ev: globalThis.PointerEvent) => {
      const [dx, dy] = parent ? toUserVector(parent, ev.clientX - start.x, ev.clientY - start.y) : [0, 0];
      let w = Math.max(1, base.w + dx), h = Math.max(1, base.h + dy);
      if (n.kind === "image" && !ev.shiftKey && base.w > 0) h = Math.max(1, w * (base.h / base.w));
      return { w, h };
    };
    const move = (ev: globalThis.PointerEvent) => {
      // The outline grows in proportion; the page itself is rendered again after the save.
      const { w, h } = sizeAt(ev);
      setBoxes([{ qid: n.qid!, x: box.x, y: box.y, w: box.w * (w / base.w), h: n.kind === "textblock" ? box.h : box.h * (h / base.h) }]);
    };
    const up = (ev: globalThis.PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      const { w, h } = sizeAt(ev);
      if (Math.abs(w - base.w) < 0.05 && Math.abs(h - base.h) < 0.05) { measure(); return; }
      void save(resizeEdits(root ?? null, n.qid!, w, h), `Resize ${n.qid}`);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  // The polygon of one selected shaped textblock: corners and edge midpoints as handles.
  const shapeNode = shapeFrame && selected.length === 1 && selected[0] === shapeFrame.qid ? index.get(shapeFrame.qid) : undefined;
  const shapePts = shapeNode ? shapeOf(valueOf(shapeNode)) : undefined;
  const shapeEditor = shapeFrame && shapeNode && shapePts ? (k: number) => (
    <PressShape points={shapePts} size={k} disabled={busy}
      toPage={([x, y]) => { const p = new DOMPoint(x, y).matrixTransform(shapeFrame.toPage); return [p.x, p.y]; }}
      toLayerVector={(sx, sy) => toUserVector(shapeFrame.parent, sx, sy)}
      onCommit={(pts: Pt[], what) => save(shapeEdits(root ?? null, shapeFrame.qid, pts), `${what} of ${shapeFrame.qid}`)} />
  ) : undefined;

  const selNodes = selected.map((q) => index.get(q)).filter((n): n is PressNode => n !== undefined);
  const unmovable = selNodes.filter((n) => !moveKind(n));
  const unmarked = [...index.keys()].length === 0 && svgText !== undefined;

  return (
    <div className="press">
      <div className="press-toolbar" role="toolbar" aria-label="Press tools">
        <button aria-pressed={tool === "select"} title="Selection (V): selects whole groups" onClick={() => setTool("select")}>Select</button>
        {advanced && <>
        <button aria-pressed={tool === "direct"} title="Direct selection (A): selects one layer inside a group" onClick={() => setTool("direct")}>Direct</button>
        <button disabled={busy || selected.length !== 1} title="Duplicate (Ctrl-D): a copy beside it" onClick={() => void duplicate()}>Duplicate</button>
        <button disabled={busy || selected.length === 0} title="Group (Ctrl-G)" onClick={group}>Group</button>
        <button disabled={busy || selNodes.length !== 1 || !selNodes[0]!.group} title="Ungroup (Shift-Ctrl-G)" onClick={ungroup}>Ungroup</button>
        <button disabled={busy || selected.length === 0} title="Repeat: the selection drawn once per time or position, written once (its times, grid and copies in the form)" onClick={repeat}>Repeat</button>
        <span className="press-align" role="group" aria-label="Arrange">
          {ARRANGE.map(([how, what]) => (
            <button key={how} aria-label={what} disabled={busy || selected.length === 0}
              title={`${what} (${how === "front" ? "Shift-Ctrl-]" : how === "forward" ? "Ctrl-]" : how === "backward" ? "Ctrl-[" : "Shift-Ctrl-["}): later layers are drawn on top`}
              onClick={() => arrange(how)}><StackIcon how={how} /></button>
          ))}
        </span>
        <span className="press-align" role="group" aria-label="Align">
          {ALIGN.map(([how, what]) => (
            <button key={how} aria-label={what} disabled={busy || selected.length < (how.endsWith("distribute") ? 3 : 1)}
              title={`${what}${how.endsWith("distribute") ? ": equal gaps, the outermost stay" : selected.length === 1 ? " (to the page)" : " (to the selection)"}`}
              onClick={() => align(how, what)}><AlignIcon how={how} /></button>
          ))}
        </span>
        <button disabled={busy || !customerOf(file)} title="Ready-made tables, maps and texts of the customer: one click inserts one" onClick={() => setCataloguing(true)}>Catalogue…</button>
        <button disabled={busy || !customerOf(file)} title="Adds a weather map, a contour map or a superblock of the customer" onClick={() => setAddingBlock(true)}>Add block…</button>
        <select aria-label="Add layer" disabled={busy} value="" title="Adds a layer: into the group being edited, else after the selected layer, else on top of the page"
          onChange={(e) => { const k = e.target.value as NewLayerKind; e.target.value = ""; if (k) void addLayer(k); }}>
          <option value="">Add layer…</option>
          {NEW_LAYER_KINDS.map((k) => <option key={k} value={k}>{NEW_LAYER_LABELS[k]}</option>)}
        </select>
        </>}
        <span className="press-time">
          {timeF.input("Time (UTC)", "2026-11-21T06:00Z", 17, "The data time; a press product without one uses the run hour")}
          {runtimeF.input("Run time (UTC)", "now", 17, "The run time of the product (Dali runtime): conditions, the product day, timetext now")}
          {dayshiftF.input("Day shift", "0", 3, "Days added to the product day (Dali dayshift)")}
        </span>
        <span className="press-zoom">
          <button aria-pressed={zoom === "fit"} onClick={() => setZoom("fit")} title="Fit the page to the canvas width">Fit</button>
          <button aria-pressed={zoom === 1} onClick={() => setZoom(1)} title="The page's own size">100%</button>
          <button aria-label="Zoom out" onClick={() => setZoom((z) => Math.max(0.25, (z === "fit" ? currentScale() : z) / 1.25))}>−</button>
          <button aria-label="Zoom in" onClick={() => setZoom((z) => Math.min(16, (z === "fit" ? currentScale() : z) * 1.25))}>+</button>
        </span>
        <button title="The PDF the server makes for print, at the time above, in a new tab" onClick={() => { void printProof(); }}>Print proof</button>
        {advanced && <ReferenceControl ctl={reference} />}
        <label className="press-mode" title="Simple: the basic tools, and of a layer its template fields. Advanced: every tool and setting. Remembered in this browser">
          <input type="checkbox" aria-label="Advanced" checked={advanced} onChange={(e) => setAdvanced(e.target.checked)} /> Advanced
        </label>
        {isolation !== undefined && <span className="press-iso">Inside {isolation} <button onClick={() => setIsolation(undefined)} title="Leave the group (Esc)">Leave</button></span>}
      </div>
      <div className="press-status">
        {updating ? <span className="note" role="status">Saved; the server shows the change in about 10 s…</span> : loading && <span className="note">Rendering…</span>}
        {selNodes.length > 0 && <span className="note">{selNodes.map(label).join(", ")}{unmovable.length > 0 ? ` — ${unmovable.map(label).join(", ")} cannot be moved; group to move` : ""}</span>}
        {boxes.length > 0 && (() => {
          // the selection's outer box in the page's units, and in millimetres
          const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y));
          const w = Math.max(...boxes.map((b) => b.x + b.w)) - x, h = Math.max(...boxes.map((b) => b.y + b.h)) - y;
          const press = root !== null && typeof root === "object" && !Array.isArray(root) ? root.press : undefined;
          const page = press !== null && typeof press === "object" && !Array.isArray(press) ? press.page : undefined;
          const unit = page !== null && typeof page === "object" && !Array.isArray(page) && typeof page.unit === "string" ? page.unit : "pt";
          const toMm = unit === "mm" ? 1 : unit === "px" ? 25.4 / 96 : 25.4 / 72;
          const r1 = (v: number) => Math.round(v * 10) / 10;
          const mm = unit === "mm" ? "" : ` (${r1(w * toMm)} × ${r1(h * toMm)} mm)`;
          return <span className="note press-size" aria-label="Selection size">{`x ${r1(x)} y ${r1(y)} · ${r1(w)} × ${r1(h)} ${unit}${mm}`}</span>;
        })()}
      </div>
      {addingBlock && customerOf(file) && <PressAddBlock customer={customerOf(file)!} blocks={blocks} onCancel={() => setAddingBlock(false)} onAdd={(c) => { void addBlock(c); }} />}
      {regionFor !== undefined && customerOf(file) && index.get(regionFor) && (() => {
        const rn = index.get(regionFor)!;
        const rv = valueOf(rn);
        return rv !== null && typeof rv === "object" && !Array.isArray(rv)
          ? <RegionPicker customer={customerOf(file)!} map={rv} mapPath={rn.path} shapes={typeof blocks === "object" ? blocks.shapes : []}
              onSave={saveRegion} onClose={() => setRegionFor(undefined)}
              onMakeRepeat={() => { void save(timesToRepeatEdits(root ?? null, regionFor), `Repeat ${regionFor} per time`); }} />
          : null;
      })()}
      {cataloguing && customerOf(file) && <PressCatalogue customer={customerOf(file)!} blocks={blocks} onCancel={() => setCataloguing(false)} onPick={(i) => { void addFromCatalogue(i); }} />}
      {picking && customerOf(file) && <PressImagePicker customer={customerOf(file)!} onCancel={() => setPicking(false)} onPick={(sym) => { setPicking(false); void addLayer("image", sym); }} />}
      {problem && <p className="error" role="alert">{problem}</p>}
      {problem && <ProducerUsers root={resolved ?? root} problem={problem} onPick={(q) => setSelected([q])} />}
      {unmarked && <p className="note">No layer has a qid: add qids to the layers to select them on the page.</p>}
      <div className="press-body">
        <aside className="press-layers" aria-label="Layers">
          <input className="press-filter" type="search" aria-label="Filter layers" placeholder="Filter layers by name or type" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <PressLayers nodes={tree} selected={selected} hidden={hidden} locked={locked} isolation={isolation}
            shown={shownRows} folded={folded} onFold={(q) => toggle(folded, q, setFolded)}
            hovered={shownHover?.replace(/\/\d+$/, "")}
            onPick={selectFromList} onHide={(q) => toggle(hidden, q, setHidden)} onLock={(q) => toggle(locked, q, setLocked)}
            onHover={(q) => { hoverAt.current = undefined; setHoverMark(undefined); setHover(q); }} />
        </aside>
        <div className="press-canvas" tabIndex={0} aria-label="Page" onKeyDown={onKeyDown}>
          <div className="press-stage">
            <div ref={host} className="press-host" data-tool={tool} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp} onPointerLeave={() => setHover(undefined)} onDoubleClick={onDoubleClick} tabIndex={-1}
              data-hover={shownHover} />
            {advanced && <ReferenceImage ctl={reference} size={(() => { const r = svgRoot()?.getBoundingClientRect(); return r ? { width: r.width, height: r.height } : undefined; })()} />}
            <SelectionOverlay svg={svgRoot()} boxes={boxes} guides={guides} marquee={marqueeBox} hover={shownHover !== undefined && hoverBoxes.length > 0 ? { boxes: hoverBoxes, label: hoverLabel(shownHover) } : undefined} {...(resizable ? { onResizeStart: startResize } : {})} extra={shapeEditor} />
          </div>
        </div>
        <aside className="press-side">
          <ExposeContext.Provider value={{
            exposed: (p) => isExposed(root ?? null, p),
            toggle: (p, name) => { const on = isExposed(root ?? null, p); void save(exposeEdits(root ?? null, p, on ? undefined : name), on ? `Remove template field ${name}` : `Template field ${name}`); },
          }}>{properties()}</ExposeContext.Provider>
        </aside>
      </div>
      <p className="note">Click selects a group, Shift-click adds, double-click enters a group (Esc leaves). Drag or arrow keys move (Shift: 10). Add layer puts a new layer after the selected one (inside the group being edited). A shaped text block: drag a corner, drag an edge's middle dot to add a corner, Alt-click a corner to remove it.</p>
    </div>
  );
}

/** A 14 px icon of an arrange button: two squares, the moved one solid, an arrow for one step. */
function StackIcon({ how }: { how: StackHow }) {
  const up = how === "front" || how === "forward";
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" style={{ verticalAlign: "-2px" }}>
      <rect x={up ? 1 : 5} y={up ? 1 : 5} width="8" height="8" fill="none" stroke="currentColor" opacity="0.6" />
      <rect x={up ? 5 : 1} y={up ? 5 : 1} width="8" height="8" fill="currentColor" opacity={how === "forward" || how === "backward" ? 0.55 : 1} />
    </svg>
  );
}

/** A 14 px icon of an align or distribute button: the edge or centre line and two bars (three for distributing). */
function AlignIcon({ how }: { how: AlignHow }) {
  // drawn for the horizontal case (x along the line's normal), turned for the vertical ones
  const flip = how === "top" || how === "vcenter" || how === "bottom" || how === "vdistribute";
  const h = flip ? ({ top: "left", vcenter: "hcenter", bottom: "right", vdistribute: "hdistribute" } as Record<string, AlignHow>)[how]! : how;
  const parts: [number, number, number, number][] = h === "hdistribute"
    ? [[1, 3, 3, 8], [5.5, 3, 3, 8], [10, 3, 3, 8]]
    : h === "left" ? [[1, 1, 1, 12], [3, 3, 9, 3], [3, 8, 5, 3]]
    : h === "right" ? [[12, 1, 1, 12], [2, 3, 9, 3], [6, 8, 5, 3]]
    : [[6.5, 1, 1, 12], [2.5, 3, 9, 3], [4.5, 8, 5, 3]];
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" style={{ verticalAlign: "-2px" }}>
      <g fill="currentColor" transform={flip ? "matrix(0 1 1 0 0 0)" : undefined}>
        {parts.map(([x, y, w, hh], i) => <rect key={i} x={x} y={y} width={w} height={hh} opacity={i === 0 && h !== "hdistribute" ? 1 : 0.75} />)}
      </g>
    </svg>
  );
}

/** A text setting applied on Enter or blur, kept in this browser under key; empty clears it. */
function useStoredField(key: string, invalid: (t: string) => string | undefined, notify: PressViewProps["notify"]) {
  const read = () => { try { return localStorage.getItem(key) ?? ""; } catch { return ""; } };
  const [value, setValue] = useState<string>(read);
  const [text, setText] = useState(value);
  useEffect(() => { const t = read(); setValue(t); setText(t); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const apply = () => {
    const t = text.trim();
    if (t === value) return;
    const why = t === "" ? undefined : invalid(t);
    if (why) { notify({ kind: "error", text: why }); return; }
    try { if (t === "") localStorage.removeItem(key); else localStorage.setItem(key, t); } catch { /* no storage */ }
    setValue(t);
  };
  const input = (label: string, placeholder: string, size: number, title: string) => (
    <label title={title}>{label} <input value={text} placeholder={placeholder} size={size}
      onChange={(e) => setText(e.target.value)} onBlur={apply} onKeyDown={(e) => { if (e.key === "Enter") apply(); }} /></label>
  );
  return { value, input };
}

/** Rectangles over the page for the selected items, drawn in the page's coordinates. */
function SelectionOverlay({ svg, boxes, guides, marquee, hover, onResizeStart, extra }: {
  svg: SVGSVGElement | null; boxes: Box[];
  /** the rectangle of a marquee drag, in page units */
  marquee?: { x: number; y: number; w: number; h: number } | undefined;
  /** the lines a drag snapped to, in page units */
  guides?: { x?: number; y?: number };
  /** what a click at the pointer would select: its outlines and its name */
  hover?: { boxes: Box[]; label: string } | undefined;
  /** more handles, given the size of a 10 px handle in page units */
  extra?: ((handle: number) => ReactNode) | undefined;
  /** given for one resizable selected layer: its corner handle starts a resize */
  onResizeStart?: (e: PointerEvent<SVGRectElement>, box: { x: number; y: number; w: number; h: number }) => void;
}) {
  const guided = guides !== undefined && (guides.x !== undefined || guides.y !== undefined);
  if (!svg || (boxes.length === 0 && !extra && !hover && !guided && !marquee)) return null;
  const vb = svg.viewBox?.baseVal;
  const r = svg.getBoundingClientRect();
  const w = vb && vb.width > 0 ? vb.width : r.width, h = vb && vb.height > 0 ? vb.height : r.height;
  const x0 = vb && vb.width > 0 ? vb.x : 0, y0 = vb && vb.height > 0 ? vb.y : 0;
  return (
    <svg className="press-overlay" style={{ left: 0, top: 0, width: r.width, height: r.height }}
      viewBox={`${x0} ${y0} ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true">
      {hover?.boxes.map((b, i) => <rect key={`h${i}`} className="press-hover" x={b.x} y={b.y} width={b.w} height={b.h} vectorEffect="non-scaling-stroke" />)}
      {hover && (() => {
        const px = w / Math.max(1, r.width); // one screen pixel in page units: the label keeps its size at any zoom
        const b = hover.boxes.find((x) => x.here) ?? hover.boxes[0]!;
        // above the box, or below it when the box starts at the top of the page
        const y = b.y - 14 * px < y0 ? b.y + b.h + 12 * px : b.y - 3 * px;
        return <text className="press-hover-label" x={Math.max(x0, b.x)} y={y} fontSize={11 * px} strokeWidth={3 * px}>{hover.label}</text>;
      })()}
      {boxes.map((b, i) => <rect key={i} x={b.x} y={b.y} width={b.w} height={b.h} vectorEffect="non-scaling-stroke" />)}
      {marquee && <rect className="press-marquee" x={marquee.x} y={marquee.y} width={marquee.w} height={marquee.h} vectorEffect="non-scaling-stroke" />}
      {guides?.x !== undefined && <line className="press-guide" x1={guides.x} x2={guides.x} y1={y0} y2={y0 + h} vectorEffect="non-scaling-stroke" />}
      {guides?.y !== undefined && <line className="press-guide" y1={guides.y} y2={guides.y} x1={x0} x2={x0 + w} vectorEffect="non-scaling-stroke" />}
      {extra?.((w / Math.max(1, r.width)) * 10)}
      {onResizeStart && boxes.length === 1 && (() => {
        const b = boxes[0]!, k = (w / Math.max(1, r.width)) * 10; // a 10 px square at any zoom
        return <rect className="press-handle" role="button" aria-label="Resize" x={b.x + b.w - k / 2} y={b.y + b.h - k / 2} width={k} height={k}
          onPointerDown={(e) => { e.stopPropagation(); onResizeStart(e, b); }} />;
      })()}
    </svg>
  );
}

function PressLayers({ nodes, selected, hidden, locked, isolation, hovered, shown, folded, onFold, onPick, onHide, onLock, onHover }: {
  nodes: PressNode[]; selected: string[]; hidden: Set<string>; locked: Set<string>; isolation: string | undefined;
  /** the rows a filter keeps (undefined: no filter) */
  shown: Set<PressNode> | undefined;
  /** groups whose rows are folded away (ignored while filtering) */
  folded: Set<string>; onFold: (q: string) => void;
  /** the qid a click on the page would select now: its row is tinted */
  hovered: string | undefined;
  onPick: (n: PressNode, extend: boolean) => void; onHide: (q: string) => void; onLock: (q: string) => void;
  /** the pointer entered (a qid) or left (undefined) a row */
  onHover: (q: string | undefined) => void;
}) {
  const rows = shown ? nodes.filter((n) => shown.has(n)) : nodes;
  if (rows.length === 0) return null;
  return (
    <ul className="press-tree">
      {rows.map((n, i) => (
        <li key={i} className={[n.qid !== undefined && selected.includes(n.qid) ? "sel" : "", n.qid === isolation ? "iso" : ""].join(" ").trim() || undefined}>
          <span className={n.qid !== undefined && n.qid === hovered ? "press-row hov" : "press-row"}
            onMouseEnter={() => { if (n.qid !== undefined && n.kind !== "view") onHover(n.qid); }} onMouseLeave={() => onHover(undefined)}>
            {n.children.length > 0 && n.qid !== undefined && !shown
              ? <button className="icon press-fold" aria-label={`${folded.has(n.qid) ? "Unfold" : "Fold"} ${n.qid}`} title={folded.has(n.qid) ? "Show its layers" : "Hide its layers in this list"}
                  onClick={() => onFold(n.qid!)}>{folded.has(n.qid) ? "▸" : "▾"}</button>
              : <span className="press-fold-space" />}
            {n.qid !== undefined && n.kind !== "view" && <>
              <button className="icon" aria-pressed={hidden.has(n.qid)} aria-label={`${hidden.has(n.qid) ? "Show" : "Hide"} ${n.qid}`} title="Hide on the page (not saved)" onClick={() => onHide(n.qid!)}>{hidden.has(n.qid) ? "◌" : "●"}</button>
              <button className="icon" aria-pressed={locked.has(n.qid)} aria-label={`${locked.has(n.qid) ? "Unlock" : "Lock"} ${n.qid}`} title="Lock: not selectable on the page (not saved)" onClick={() => onLock(n.qid!)}>{locked.has(n.qid) ? "🔒" : "·"}</button>
            </>}
            <button className="press-name" disabled={n.qid === undefined || n.kind === "view"} onClick={(e) => onPick(n, e.shiftKey)}>
              {n.qid ?? (n.include ?? "(no qid)")}
            </button>
            <span className="note" title={n.layersFrom ? `Its layers come from ${n.layersFrom}; they are edited there` : undefined}> {n.kind}{n.group ? " group" : ""}{n.layersFrom ? `, layers from ${n.layersFrom.replace(/^(ref|json):/, "")}` : ""}</span>
          </span>
          {n.children.length > 0 && (shown || n.qid === undefined || !folded.has(n.qid)) && <PressLayers nodes={n.children} selected={selected} hidden={hidden} locked={locked} isolation={isolation} hovered={hovered}
            shown={shown} folded={folded} onFold={onFold} onPick={onPick} onHide={onHide} onLock={onLock} onHover={onHover} />}
        </li>
      ))}
    </ul>
  );
}
