// The editing state of one editable view: dirty tracking, save, conflicts, the shared-file dialog and
// the "changed on disk" banner. The view renders `bar` above and `overlays` around its CodeView.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { CssEdit, JsonEdit } from "@smartmet-layer-editor/core";
import type { BatchEditRequest, ConflictDto, FileDto, ProductEntry, TreeDto } from "@smartmet-layer-editor/server/dto";
import { api } from "../api";
import { ConflictDialog } from "../components/ConflictDialog";
import { UsageDialog, type PrivateCopyOffer } from "../components/UsageDialog";
import { formatRoute } from "../route";
import { appliedText, cssEdits, jsonEdits, privateCopyName, registerDirty, repointEdit, saveBatch } from "./session";

export interface EditTarget {
  /** The file the edit is written to. */
  file: string;
  kind: "json" | "css";
  /** The file's exact text and raw-byte hash as loaded. */
  fileText: string;
  hash: string;
  /** The text the editor starts from (compact JSON, or the exact CSS). */
  shownText: string;
  /** Products using the file; more than one asks before the first edit. */
  usedBy?: ProductEntry[];
  /** The product the user came from: offers a private copy when it uses the file. */
  product?: string;
  /**
   * JSON only: called with the edits before they are sent; resolves with the edits to send instead, or
   * undefined to cancel the save (e.g. the variant scope question).
   */
  beforeSave?: (edits: JsonEdit[]) => Promise<JsonEdit[] | undefined>;
}

interface CopyPlan { name: string; productHash: string; repoint: JsonEdit[] }
type Message = { kind: "error" | "note"; text: string };

export interface EditSession {
  editorProps: { editable: boolean; onChange: (t: string) => void; onSave: () => void; resetKey: number };
  dirty: boolean;
  bar: ReactNode;
  overlays: ReactNode;
  /** True while there are unsaved edits (synchronous). */
  isDirty: () => boolean;
  /**
   * Called by the view before it applies a (re)loaded file, with the file's hash (undefined: the load
   * failed). While dirty, a different hash is not applied (it would replace the user's text): the
   * "Changed on disk" banner is shown instead and false is returned.
   */
  acceptLoad: (hash: string | undefined) => boolean;
}

/** Every file the tree lists (layers, resources, products), for json: lookup shadowing checks. */
function treeFiles(t: TreeDto): Set<string> {
  const s = new Set<string>();
  for (const r of t.roots) {
    r.resources.forEach((f) => s.add(f));
    for (const c of r.customers) { c.layerFiles.forEach((f) => s.add(f)); c.products.forEach((p) => s.add(p.file)); }
  }
  return s;
}

/** reload resolves once the reloaded file is applied (or the load failed). */
export function useEdit(target: EditTarget | undefined, reload: () => Promise<void>): EditSession {
  const [dirty, setDirtyState] = useState(false);
  const dirtyRef = useRef(false);
  const setDirty = (d: boolean) => { dirtyRef.current = d; setDirtyState(d); };
  const textRef = useRef("");
  const [resetKey, setResetKey] = useState(0);
  const [message, setMessage] = useState<Message>();
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false); // synchronous: a second Ctrl-S while saving sends nothing
  const lastSaved = useRef<{ file: string; hash: string }>(undefined);
  const [known, setKnown] = useState<Set<string>>();
  const [copyName, setCopyName] = useState<string>(); // the name to offer again after "already exists"
  const [conflict, setConflict] = useState<{ conflict: ConflictDto; mine?: string }>();
  const [banner, setBanner] = useState(false);
  const [usage, setUsage] = useState(false);
  const [acked, setAcked] = useState(false);
  const [copy, setCopy] = useState<CopyPlan>();
  const [productFile, setProductFile] = useState<FileDto>();
  const targetRef = useRef(target);
  targetRef.current = target;

  const file = target?.file, hash = target?.hash, shown = target?.shownText;
  // A new file, a new version of it (after a save or reload) or another shown text: start clean (the
  // CodeView replaces its text and drops its local history).
  useEffect(() => {
    textRef.current = shown ?? "";
    setDirty(false); setMessage(undefined); setConflict(undefined); setBanner(false);
  }, [file, hash, shown]);
  useEffect(() => { setAcked(false); setCopy(undefined); setUsage(false); setProductFile(undefined); setCopyName(undefined); }, [file]);

  useEffect(() => registerDirty(() => dirtyRef.current), []);
  useEffect(() => {
    if (!dirty) return;
    const onBefore = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", onBefore);
    return () => window.removeEventListener("beforeunload", onBefore);
  }, [dirty]);

  const shared = !!target && (target.usedBy?.length ?? 0) > 1;
  const offerCopy = shared && target.kind === "json" && !!target.product && target.usedBy!.some((p) => p.file === target.product);

  const discard = useCallback(() => {
    textRef.current = targetRef.current?.shownText ?? "";
    setDirty(false); setMessage(undefined); setConflict(undefined); setBanner(false); setUsage(false); setCopy(undefined); setAcked(false);
    setResetKey((k) => k + 1);
  }, []);
  const reloadDiscarding = useCallback(() => { discard(); void reload(); }, [discard, reload]);

  const onChange = useCallback((t: string) => {
    const tg = targetRef.current;
    if (!tg) return;
    textRef.current = t;
    const d = t !== tg.shownText;
    setDirty(d);
    if (d) setMessage(undefined);
    if (d && (tg.usedBy?.length ?? 0) > 1 && !ackedRef.current) setUsage(true);
  }, []);
  const ackedRef = useRef(acked);
  ackedRef.current = acked;

  // The product file (for the private copy's repoint edit) and the checkout's file list (for json:
  // lookup shadowing and existing copy names).
  useEffect(() => {
    if (!usage || !offerCopy || (productFile && known)) return;
    let live = true;
    if (!productFile) api<FileDto>("/api/file", { file: target.product! }).then((d) => { if (live) setProductFile(d); },
      () => { if (live) setProductFile({ file: target.product!, kind: "json", issues: [] }); });
    if (!known) api<TreeDto>("/api/tree").then((t) => { if (live) setKnown(treeFiles(t)); }, () => { if (live) setKnown(new Set()); });
    return () => { live = false; };
  }, [usage, offerCopy, productFile, known, target?.product]); // eslint-disable-line react-hooks/exhaustive-deps

  const repoint = (name: string) => productFile?.text === undefined || !productFile.hash || !known ? undefined
    : repointEdit(target!.product!, productFile.text, target!.file, name.trim(), known);
  const copyCheck = (name: string): string | undefined => {
    if (!target?.product || !productFile || !known) return undefined;
    if (productFile.text === undefined || !productFile.hash) return `${target.product} cannot be read`;
    const r = repoint(name)!;
    return r.ok ? undefined : r.reason;
  };

  const save = useCallback(async () => {
    const tg = targetRef.current;
    if (!tg || savingRef.current || !dirtyRef.current) return;
    const text = textRef.current;
    const c = tg.kind === "css" ? cssEdits(tg.fileText, text) : jsonEdits(tg.fileText, text);
    if (!c.ok) { setMessage({ kind: "error", text: c.reason }); return; }
    if (!c.edits.length) { setMessage({ kind: "note", text: "Nothing to save: the edit changes only formatting" }); return; }
    // The editor stays read-only from here until the reloaded text is in place, so no keystroke is
    // typed into a text that the reload then replaces.
    savingRef.current = true; setSaving(true);
    let json = c.edits as JsonEdit[];
    if (tg.kind === "json" && tg.beforeSave) {
      const changed = await tg.beforeSave(json).catch(() => undefined);
      if (changed === undefined || targetRef.current?.file !== tg.file) { savingRef.current = false; setSaving(false); return; }
      json = changed;
    }
    const body: { json?: JsonEdit[]; css?: CssEdit[] } = tg.kind === "css" ? { css: c.edits as CssEdit[] } : { json };
    const req: BatchEditRequest = copy && tg.product
      ? { copies: [{ from: tg.file, to: copy.name }], label: `Private copy ${copy.name} for ${tg.product}`,
          edits: [{ file: copy.name, baseHash: tg.hash, ...body }, { file: tg.product, baseHash: copy.productHash, json: copy.repoint }] }
      : { edits: [{ file: tg.file, baseHash: tg.hash, ...body }], label: `Edit ${tg.file}` };
    try {
      const out = await saveBatch(req);
      if (targetRef.current?.file !== tg.file) return; // navigated away meanwhile
      if (out.kind === "saved") {
        const own = out.response.files.find((f) => f.file === (copy ? copy.name : tg.file));
        lastSaved.current = own && { file: own.file, hash: own.hash };
        setDirty(false); setMessage(undefined);
        if (copy && tg.product) window.location.hash = formatRoute({ view: "file", file: copy.name });
        else await reload();
      } else if (out.kind === "conflict" && copy && out.conflict.file === copy.name) {
        // the copy target exists: ask for another name
        setKnown((k) => new Set(k).add(copy.name));
        setMessage({ kind: "error", text: `${copy.name} already exists; choose another name` });
        setCopyName(copy.name); setCopy(undefined); setAcked(false); setUsage(true);
      } else if (out.kind === "conflict") setConflict({ conflict: out.conflict, mine: appliedText(tg.fileText, body) });
      else setMessage({ kind: "error", text: out.kind === "refused" ? out.reason : out.message });
    } finally {
      savingRef.current = false; setSaving(false);
    }
  }, [copy, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const acceptLoad = useCallback((h: string | undefined): boolean => {
    const tg = targetRef.current;
    if (!tg || !dirtyRef.current || h === tg.hash) return true;
    const own = lastSaved.current;
    if (!(own && own.file === tg.file && own.hash === h)) setBanner(true); // our own write is not "changed on disk"
    return false;
  }, []);

  const offer: PrivateCopyOffer | undefined = offerCopy && target ? {
    product: target.product!, defaultName: copyName ?? privateCopyName(target.file, target.product!),
    check: productFile && known ? copyCheck : undefined,
  } : undefined;

  const bar = target && (
    <div className="editbar">
      <span className={dirty ? "dirty" : "clean"} aria-label={dirty ? "Unsaved edits" : "Saved"} title={dirty ? "Unsaved edits" : "No unsaved edits"}>{dirty ? "● modified" : ""}</span>
      <button onClick={() => { void save(); }} disabled={!dirty || saving} title="Save (Ctrl/Cmd-S)">{saving ? "Saving…" : "Save"}</button>
      {copy && <span className="note">Saves to a private copy {copy.name}</span>}
      {target.kind === "css" && <span className="note hint">Only declaration values can be changed here; other CSS changes are made in a text editor.</span>}
      {message && <span className={message.kind === "error" ? "error" : "note"} role={message.kind === "error" ? "alert" : "status"}>{message.text}</span>}
    </div>
  );

  const overlays = target && (
    <>
      {banner && (
        <div className="banner" role="alert">
          Changed on disk — <button onClick={reloadDiscarding}>Reload</button> / <button onClick={() => setBanner(false)}>Keep editing (save will conflict)</button>
        </div>
      )}
      {conflict && <ConflictDialog conflict={conflict.conflict} mine={conflict.mine} onReload={reloadDiscarding} onClose={() => setConflict(undefined)} />}
      {usage && shared && (
        <UsageDialog file={target.file} usedBy={target.usedBy!} copy={offer}
          onEditShared={() => { setAcked(true); setUsage(false); }}
          onCancel={discard}
          onPrivateCopy={(name) => {
            const r = repoint(name);
            if (!r?.ok || !productFile?.hash) return;
            setCopy({ name: name.trim(), productHash: productFile.hash, repoint: r.edits });
            setAcked(true); setUsage(false); setMessage(undefined);
          }} />
      )}
    </>
  );

  // Read-only while saving: the reload that follows replaces the text.
  return { editorProps: { editable: !!target && !saving, onChange, onSave: () => { void save(); }, resetKey }, dirty, bar, overlays,
    isDirty: () => dirtyRef.current, acceptLoad };
}
