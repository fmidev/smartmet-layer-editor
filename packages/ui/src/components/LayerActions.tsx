// The structural actions of one outline node whose layer is written in the product file itself: add,
// duplicate, delete, move and add a qid. Each runs a core op on the file's exact text and saves its
// edits as one batch (one undo step).
import { useEffect, useRef, useState } from "react";
import {
  addLayer, addQid, deleteLayer, duplicateLayer, layerTypes, moveLayer, suggestQid,
  type JsonEdit, type JsonPath, type JsonValue, type OpResult,
} from "@smartmet-layer-editor/core";
import type { OutlineDto } from "@smartmet-layer-editor/server/dto";
import { saveBatch } from "../edit/session";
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

/** Renames qids in `v` that are taken (`_copy`, `_copy2`… style numbering) so the copy stays unique. `taken` is lower case. */
function uniquifyQids(v: JsonValue, taken: Set<string>): JsonValue {
  if (Array.isArray(v)) return v.map((x) => uniquifyQids(x, taken));
  if (v === null || typeof v !== "object") return v;
  const o: { [k: string]: JsonValue } = {};
  for (const [k, x] of Object.entries(v)) {
    if (k === "qid" && typeof x === "string") {
      let n = x;
      for (let i = 2; taken.has(n.toLowerCase()); i++) n = `${x}${i}`;
      taken.add(n.toLowerCase());
      o[k] = n;
    } else o[k] = uniquifyQids(x, taken);
  }
  return o;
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

  const lowerQids = new Set([...p.qids].map((q) => q.toLowerCase()));
  const hasLayers = layersArrayAt(p.root, node.path) !== undefined;

  // The file changed (a save, an undo, a reload): whatever dialog is open was made from the old text.
  useEffect(() => { setOpen(false); setDialog(undefined); }, [p.hash]);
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
  const run = (d: () => OpResult, what: string) => { setOpen(false); void send(d(), what); };

  const duplicate = (): OpResult => {
    const foreign = descendants(node).filter((c) => c.source.file !== p.productFile && c.qid !== undefined);
    if (foreign.length) return { ok: false, reason: `This layer includes ${foreign[0].source.file}, which has qids; a copy would repeat them` };
    const r = duplicateLayer(p.text, node.path);
    if (!r.ok) return r;
    // core made the copy's qids unique within the file; included files can still hold the same ones
    const edits = r.edits.map((e) => (e.op === "insert" ? { ...e, value: uniquifyQids(e.value, new Set(lowerQids)) } : e));
    return { ok: true, edits };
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
    setDialog(undefined);
    void send(addQid(p.text, node.path, q), `Add qid ${q} to layer ${label}`);
  };
  const submitAdd = () => {
    setDialog(undefined);
    const skeleton: JsonValue = { layer_type: type };
    if (inside) void send(addLayer(p.text, [...node.path, "layers"], layersArrayAt(p.root, node.path)?.length ?? node.children.length, skeleton), `Add layer ${type} to ${label}`);
    else void send(addLayer(p.text, parent, idx + 1, skeleton), `Add layer ${type} after ${label}`);
  };
  const submitMove = () => {
    const t = p.targets[dest];
    setDialog(undefined);
    if (t) void send(moveLayer(p.text, node.path, t.path, t.count), `Move layer ${label} to ${t.label}`);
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
            {item("Duplicate", () => run(duplicate, `Duplicate layer ${label}`))}
            {item("Delete…", () => { setOpen(false); setDialog("delete"); })}
            {item("Move up", () => run(() => moveLayer(p.text, node.path, parent, idx - 1), `Move layer ${label} up`), idx === 0)}
            {item("Move down", () => run(() => moveLayer(p.text, node.path, parent, idx + 2), `Move layer ${label} down`), idx >= p.count - 1)}
            {item("Move to group/view…", startMove, p.targets.length === 0)}
            {node.qid === undefined && item("Add qid…", startQid)}
          </>}
        </div>
      )}
      {dialog === "delete" && (
        <ConfirmDialog title={`Delete layer ${label}?`} confirm="Delete" cancel="Cancel"
          onCancel={() => setDialog(undefined)}
          onConfirm={() => { setDialog(undefined); void send(deleteLayer(p.text, node.path), `Delete layer ${label}`); }}>
          <code className="compact-json">{compact}</code>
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
