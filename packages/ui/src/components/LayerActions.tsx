// The structural actions of one outline node whose layer is written in the product file itself: add,
// duplicate, delete, move and add a qid. Each runs a core op on the file's exact text and saves its
// edits as one batch (one undo step). Before a delete, move, duplicate or add, the server is asked what
// depends on the layer (ruling R10): a `ref:` whose target would shift refuses the action, and the delete
// confirmation lists the layers using its ids, the refs into it and the styles and variants using its qids.
import { useEffect, useRef, useState } from "react";
import {
  addLayer, addQid, deleteLayer, duplicateLayer, layerTypes, moveLayer, suggestQid,
  type JsonEdit, type JsonPath, type JsonValue, type OpResult,
} from "@smartmet-layer-editor/core";
import type { DependentsDto, OutlineDto } from "@smartmet-layer-editor/server/dto";
import { api } from "../api";
import { saveBatch } from "../edit/session";
import { formatRoute } from "../route";
import { ConfirmDialog } from "./ConfirmDialog";

/** A group or view a layer can be moved into. */
export interface MoveTarget { label: string; path: JsonPath; count: number }
export type Notice = { kind: "error" | "note"; text: string };

export interface LayerActionsProps {
  node: OutlineDto;
  /** Position among its siblings (the layers array it lives in). */
  index: number;
  count: number;
  productFile: string;
  /** The product file's exact text, its parsed value and its hash as loaded. */
  text: string;
  root: JsonValue | undefined;
  hash: string;
  /** Every qid of the resolved product (also those from included files and variants); compared case-insensitively. */
  qids: Set<string>;
  /** Every `id` of the resolved product: a duplicate's copied ids avoid them (and the qids). */
  ids?: Set<string>;
  targets: MoveTarget[];
  /** Why the actions are unavailable right now (e.g. unsaved edits). */
  blocked?: string;
  notify: (n: Notice | undefined) => void;
  /** Called after the product file changed (or was found changed): reload it. */
  onChanged: () => void;
}

/** A short name for messages: the qid, else the type, else the tag. */
export const nodeLabel = (n: OutlineDto): string => n.qid ?? n.layerType ?? n.tag ?? (n.kind === "view" ? `view ${n.path[n.path.length - 1]}` : "layer");

/** The value at `path` of a parsed file. */
export function valueAt(root: JsonValue | undefined, path: JsonPath): JsonValue | undefined {
  let v: unknown = root;
  for (const s of path) {
    if (v === null || typeof v !== "object") return undefined;
    v = (v as Record<string | number, unknown>)[s];
  }
  return v as JsonValue | undefined;
}

const descendants = (n: OutlineDto): OutlineDto[] => n.children.flatMap((c) => [c, ...descendants(c)]);

/** The layers array of the object at `path` in the file, if it has one. */
export const layersArrayAt = (root: JsonValue | undefined, path: JsonPath): JsonValue[] | undefined => {
  const v = valueAt(root, path);
  const l = v !== null && typeof v === "object" && !Array.isArray(v) ? v.layers : undefined;
  return Array.isArray(l) ? l : undefined;
};

/** The operation /api/dependents checks: query parameters besides product and path. */
type DepQuery = { op: "delete" } | { op: "move"; to: JsonPath; index: number } | { op: "insert"; index: number };

const fetchDependents = (product: string, path: JsonPath, q: DepQuery): Promise<DependentsDto> =>
  api<DependentsDto>("/api/dependents", {
    product, path: JSON.stringify(path), op: q.op,
    ...(q.op === "move" ? { to: JSON.stringify(q.to) } : {}),
    ...(q.op !== "delete" ? { index: String(q.index) } : {}),
  });

const Loc = ({ file, line }: { file?: string; line?: number }) => file === undefined ? null
  : <a href={formatRoute({ view: "file", file, ...(line === undefined ? {} : { line }) })}>{file}{line === undefined ? "" : `:${line}`}</a>;

const EFFECT = { removed: "points to this layer", inside: "points into this layer", shifted: "points to a later layer" } as const;

/** The delete confirmation's list of what breaks. */
function DependentsList({ d }: { d: DependentsDto }) {
  if (d.ids.length === 0 && d.refs.length === 0 && d.qidUsers.length === 0)
    return <p className="note">Nothing else in the product refers to this layer.</p>;
  return (
    <div className="dependents">
      {d.ids.length > 0 && <>
        <h4>Other layers use its ids</h4>
        <ul>{d.ids.flatMap((g) => g.users.map((u, i) => (
          <li key={`${g.id}-${i}`}><code>#{g.id}</code> in {u.attr} at <Loc file={u.file} line={u.line} /></li>)))}</ul>
      </>}
      {d.refs.length > 0 && <>
        <h4>References</h4>
        <ul>{d.refs.map((r, i) => <li key={i}><code>{r.ref}</code> {EFFECT[r.effect]}{r.via ? <> through <code>{r.via}</code></> : null}: <Loc file={r.file} line={r.line} /></li>)}</ul>
      </>}
      {d.qidUsers.length > 0 && <>
        <h4>Styles and variants use its qids</h4>
        <ul>{d.qidUsers.map((u, i) => <li key={i}><code>{u.qid}</code>: {u.where} <Loc file={u.file} line={u.line} /></li>)}</ul>
      </>}
    </div>
  );
}

type Dialog = "add" | "qid" | "move" | "delete";
const COMPACT_MAX = 600;

export function LayerActions(p: LayerActionsProps) {
  const { node } = p;
  const isView = node.kind === "view";
  const [open, setOpen] = useState(false);
  const [dialog, setDialog] = useState<Dialog>();
  const [busy, setBusy] = useState(false);
  const label = nodeLabel(node);
  const parent = node.path.slice(0, -1);
  const own = node.path[node.path.length - 1];
  const idx = typeof own === "number" ? own : 0;

  const [type, setType] = useState("");
  const [qid, setQid] = useState("");
  const [qidError, setQidError] = useState<string>();
  const [dest, setDest] = useState(0);
  const [inside, setInside] = useState(isView);
  const [deps, setDeps] = useState<DependentsDto>();
  const depSeq = useRef(0);

  const lowerQids = new Set([...p.qids].map((q) => q.toLowerCase()));
  const hasLayers = layersArrayAt(p.root, node.path) !== undefined;

  // The file changed (a save, an undo, a reload): whatever dialog is open was made from the old text.
  useEffect(() => { setOpen(false); setDialog(undefined); depSeq.current++; }, [p.hash]);
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("keydown", key);
    document.addEventListener("mousedown", down);
    return () => { document.removeEventListener("keydown", key); document.removeEventListener("mousedown", down); };
  }, [open]);

  const send = async (r: OpResult, what: string) => {
    p.notify(undefined);
    if (!r.ok) { p.notify({ kind: "error", text: r.reason }); return false; }
    if (r.edits.length === 0) { p.notify({ kind: "note", text: "Nothing to change" }); return false; }
    setBusy(true);
    try {
      const out = await saveBatch({ edits: [{ file: p.productFile, baseHash: p.hash, json: r.edits as JsonEdit[] }], label: what });
      if (out.kind === "saved") { p.notify({ kind: "note", text: `${what} (undo in History)` }); p.onChanged(); return true; }
      if (out.kind === "conflict") p.notify({ kind: "error", text: `${p.productFile} changed on disk; the view was reloaded, try again` });
      else p.notify({ kind: "error", text: out.kind === "refused" ? out.reason : out.message });
      if (out.kind === "conflict") p.onChanged();
      return false;
    } finally { setBusy(false); }
  };
  /**
   * The dependents for q; null (reported) when the check failed or refuses the action; undefined when
   * superseded (another check, a cancel, or the file changed meanwhile).
   */
  const check = async (q: DepQuery): Promise<DependentsDto | null | undefined> => {
    const n = ++depSeq.current;
    let d: DependentsDto;
    try { d = await fetchDependents(p.productFile, node.path, q); } catch (e) {
      if (n !== depSeq.current) return undefined;
      p.notify({ kind: "error", text: `Could not check what depends on this layer: ${e instanceof Error ? e.message : String(e)}` });
      return null;
    }
    if (n !== depSeq.current) return undefined;
    if (d.blocked) { p.notify({ kind: "error", text: d.blocked }); return null; }
    return d;
  };
  /** Runs d after the dependents check for q (and `gate`'s refusal, if any); without q (nothing can shift) at once. */
  const run = (d: () => OpResult, what: string, q?: DepQuery, gate?: (deps: DependentsDto) => string | undefined) => {
    setOpen(false);
    p.notify(undefined);
    if (!q) { void send(d(), what); return; }
    setBusy(true);
    void check(q).then((deps) => {
      setBusy(false);
      if (!deps) return;
      const why = gate?.(deps);
      if (why) p.notify({ kind: "error", text: why });
      else void send(d(), what);
    });
  };
  /** A copy repeats the json: / ref: text of its includes and ref copies, so their ids would be defined twice (the server refuses). */
  const copiedIdsRefusal = (deps: DependentsDto): string | undefined => {
    const c = deps.copiedIds[0];
    if (!c) return undefined;
    const from = c.file === undefined ? "" : ` from ${c.file}${c.line === undefined ? "" : `:${c.line}`}`;
    const how = c.via === "ref" ? " (a ref: copy)" : c.via === "substitution" ? " (a substitution)" : "";
    const more = deps.copiedIds.length > 1 ? ` (and ${deps.copiedIds.length - 1} more)` : "";
    return `This layer gets the id "${c.id}"${from}${how}${more}; a copy would define it twice`;
  };

  const duplicate = (): OpResult => {
    const foreign = descendants(node).filter((c) => c.source.file !== p.productFile && c.qid !== undefined);
    if (foreign.length) return { ok: false, reason: `This layer includes ${foreign[0].source.file}, which has qids; a copy would repeat them` };
    // copied qids and ids are renamed until unique in the whole product (includes and variants too)
    return duplicateLayer(p.text, node.path, [...p.qids, ...(p.ids ?? [])]);
  };
  const startDelete = () => {
    setOpen(false);
    p.notify(undefined);
    setDeps(undefined);
    setDialog("delete");
    void check({ op: "delete" }).then((d) => { if (d) setDeps(d); else if (d === null) setDialog(undefined); });
  };

  const startQid = () => {
    setOpen(false);
    setQid(suggestQid(valueAt(p.root, node.path) ?? {}, lowerQids));
    setQidError(undefined);
    setDialog("qid");
  };
  const startAdd = (into: boolean) => { setOpen(false); setInside(into); setType(layerTypes()[0] ?? ""); setDialog("add"); };
  const startMove = () => { setOpen(false); setDest(0); setDialog("move"); };

  const submitQid = () => {
    const q = qid.trim();
    if (q === "") { setQidError("Enter a qid"); return; }
    if (lowerQids.has(q.toLowerCase())) { setQidError(`The qid "${q}" is already used in this product`); return; }
    // the parts of press blocks are named <qid>.<part>: a dot in a written qid is refused by the server
    const isPress = p.root !== null && typeof p.root === "object" && !Array.isArray(p.root) && "press" in p.root;
    if (isPress && q.includes(".")) { setQidError("A qid of a press product cannot contain a dot (the parts of blocks are named <qid>.<part>)"); return; }
    setDialog(undefined);
    void send(addQid(p.text, node.path, q), `Add qid ${q} to layer ${label}`);
  };
  const submitAdd = () => {
    setDialog(undefined);
    const skeleton: JsonValue = { layer_type: type };
    // appending to a layers array shifts nothing
    if (inside) run(() => addLayer(p.text, [...node.path, "layers"], layersArrayAt(p.root, node.path)?.length ?? node.children.length, skeleton), `Add layer ${type} to ${label}`);
    else run(() => addLayer(p.text, parent, idx + 1, skeleton), `Add layer ${type} after ${label}`, { op: "insert", index: idx + 1 });
  };
  const submitMove = () => {
    const t = p.targets[dest];
    setDialog(undefined);
    if (t) run(() => moveLayer(p.text, node.path, t.path, t.count), `Move layer ${label} to ${t.label}`, { op: "move", to: t.path, index: t.count });
  };

  const compact = dialog === "delete" ? (() => {
    const s = JSON.stringify(valueAt(p.root, node.path)) ?? "";
    return s.length > COMPACT_MAX ? `${s.slice(0, COMPACT_MAX)}…` : s;
  })() : "";
  const dis = !!p.blocked || busy;
  const item = (text: string, onClick: () => void, disabled = false) => (
    <button role="menuitem" disabled={disabled} onClick={onClick}>{text}</button>
  );

  return (
    <span className="layer-actions" ref={box}>
      <button className="menu-button" aria-haspopup="menu" aria-expanded={open} disabled={dis} title={p.blocked ?? `Actions for ${label}`}
        aria-label={`Actions for ${label}`} onClick={() => setOpen(!open)}>⋯</button>
      {open && (
        <div className="menu" role="menu">
          {item(isView ? "Add layer…" : "Add layer after…", () => startAdd(isView))}
          {!isView && hasLayers && item("Add layer inside…", () => startAdd(true))}
          {!isView && <>
            {item("Duplicate", () => run(duplicate, `Duplicate layer ${label}`, { op: "insert", index: idx + 1 }, copiedIdsRefusal))}
            {item("Delete…", startDelete)}
            {item("Move up", () => run(() => moveLayer(p.text, node.path, parent, idx - 1), `Move layer ${label} up`, { op: "move", to: parent, index: idx - 1 }), idx === 0)}
            {item("Move down", () => run(() => moveLayer(p.text, node.path, parent, idx + 2), `Move layer ${label} down`, { op: "move", to: parent, index: idx + 2 }), idx >= p.count - 1)}
            {item("Move to group/view…", startMove, p.targets.length === 0)}
            {node.qid === undefined && item("Add qid…", startQid)}
          </>}
        </div>
      )}
      {dialog === "delete" && (
        <ConfirmDialog title={`Delete layer ${label}?`} confirm="Delete" cancel="Cancel" confirmDisabled={deps === undefined}
          onCancel={() => { depSeq.current++; setDialog(undefined); }}
          onConfirm={() => { setDialog(undefined); void send(deleteLayer(p.text, node.path), `Delete layer ${label}`); }}>
          <code className="compact-json">{compact}</code>
          {deps === undefined ? <p className="note">Checking what depends on this layer…</p> : <DependentsList d={deps} />}
        </ConfirmDialog>
      )}
      {dialog === "add" && (
        <div className="dialog-backdrop">
          <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="add-title">
            <h3 id="add-title">Add layer</h3>
            <label>Layer type <select value={type} onChange={(e) => setType(e.target.value)} autoFocus>
              {layerTypes().map((t) => <option key={t} value={t}>{t}</option>)}
            </select></label>
            <div className="dialog-buttons">
              <button onClick={submitAdd}>Add</button>
              <button onClick={() => setDialog(undefined)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
      {dialog === "qid" && (
        <div className="dialog-backdrop">
          <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="qid-title">
            <h3 id="qid-title">Add qid to {label}</h3>
            <label>qid <input value={qid} autoFocus onChange={(e) => { setQid(e.target.value); setQidError(undefined); }}
              onKeyDown={(e) => { if (e.key === "Enter") submitQid(); }} /></label>
            {qidError && <p className="error" role="alert">{qidError}</p>}
            <div className="dialog-buttons">
              <button onClick={submitQid}>Add qid</button>
              <button onClick={() => setDialog(undefined)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
      {dialog === "move" && (
        <div className="dialog-backdrop">
          <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="move-title">
            <h3 id="move-title">Move {label} to</h3>
            <select value={dest} onChange={(e) => setDest(Number(e.target.value))} autoFocus aria-label="Destination">
              {p.targets.map((t, i) => <option key={i} value={i}>{t.label}</option>)}
            </select>
            <div className="dialog-buttons">
              <button onClick={submitMove}>Move</button>
              <button onClick={() => setDialog(undefined)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
    </span>
  );
}
