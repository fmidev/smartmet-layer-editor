// The editing state of one editable view: dirty tracking, save, conflicts, the shared-file dialog and
// the "changed on disk" banner. The view renders `bar` above and `overlays` around its CodeView.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { CssEdit, JsonEdit } from "@smartmet-layer-editor/core";
import type { BatchEditRequest, ConflictDto, FileDto, ProductEntry } from "@smartmet-layer-editor/server/dto";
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
  /** A change event named the target file: check its hash on disk while dirty. */
  checkDisk: () => void;
}

export function useEdit(target: EditTarget | undefined, reload: () => void): EditSession {
  const [dirty, setDirtyState] = useState(false);
  const dirtyRef = useRef(false);
  const setDirty = (d: boolean) => { dirtyRef.current = d; setDirtyState(d); };
  const textRef = useRef("");
  const [resetKey, setResetKey] = useState(0);
  const [message, setMessage] = useState<Message>();
  const [saving, setSaving] = useState(false);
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
  useEffect(() => { setAcked(false); setCopy(undefined); setUsage(false); setProductFile(undefined); }, [file]);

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
  const reloadDiscarding = useCallback(() => { discard(); reload(); }, [discard, reload]);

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

  // The product file, for the private copy's repoint edit.
  useEffect(() => {
    if (!usage || !offerCopy || productFile) return;
    let live = true;
    api<FileDto>("/api/file", { file: target.product! }).then((d) => { if (live) setProductFile(d); },
      () => { if (live) setProductFile({ file: target.product!, kind: "json", issues: [] }); });
    return () => { live = false; };
  }, [usage, offerCopy, productFile, target?.product]); // eslint-disable-line react-hooks/exhaustive-deps

  const copyCheck = (name: string): string | undefined => {
    if (!target?.product || !productFile) return undefined;
    if (productFile.text === undefined || !productFile.hash) return `${target.product} cannot be read`;
    const r = repointEdit(target.product, productFile.text, target.file, name.trim());
    return r.ok ? undefined : r.reason;
  };

  const save = useCallback(async () => {
    const tg = targetRef.current;
    if (!tg || saving || !dirtyRef.current) return;
    const text = textRef.current;
    const c = tg.kind === "css" ? cssEdits(tg.fileText, text) : jsonEdits(tg.fileText, text);
    if (!c.ok) { setMessage({ kind: "error", text: c.reason }); return; }
    if (!c.edits.length) { setMessage({ kind: "note", text: "Nothing to save: the edit changes only formatting" }); return; }
    const body: { json?: JsonEdit[]; css?: CssEdit[] } = tg.kind === "css" ? { css: c.edits as CssEdit[] } : { json: c.edits as JsonEdit[] };
    const req: BatchEditRequest = copy && tg.product
      ? { copies: [{ from: tg.file, to: copy.name }], label: `Private copy ${copy.name} for ${tg.product}`,
          edits: [{ file: copy.name, baseHash: tg.hash, ...body }, { file: tg.product, baseHash: copy.productHash, json: copy.repoint }] }
      : { edits: [{ file: tg.file, baseHash: tg.hash, ...body }], label: `Edit ${tg.file}` };
    setSaving(true);
    const out = await saveBatch(req);
    setSaving(false);
    if (targetRef.current?.file !== tg.file) return; // navigated away meanwhile
    if (out.kind === "saved") {
      setDirty(false); setMessage(undefined);
      if (copy && tg.product) window.location.hash = formatRoute({ view: "file", file: copy.name });
      else reload();
    } else if (out.kind === "conflict") setConflict({ conflict: out.conflict, mine: appliedText(tg.fileText, body) });
    else setMessage({ kind: "error", text: out.kind === "refused" ? out.reason : out.message });
  }, [saving, copy, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const checkDisk = useCallback(() => {
    const tg = targetRef.current;
    if (!tg || !dirtyRef.current) return;
    api<FileDto>("/api/file", { file: tg.file }).then((d) => {
      if (targetRef.current?.file === tg.file && dirtyRef.current && d.hash !== targetRef.current.hash) setBanner(true);
    }, () => { /* the next save reports it */ });
  }, []);

  const offer: PrivateCopyOffer | undefined = offerCopy && target ? {
    product: target.product!, defaultName: privateCopyName(target.file, target.product!), check: productFile ? copyCheck : undefined,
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
            const n = name.trim();
            const r = productFile?.text !== undefined ? repointEdit(target.product!, productFile.text, target.file, n) : undefined;
            if (!r?.ok || !productFile?.hash) return;
            setCopy({ name: n, productHash: productFile.hash, repoint: r.edits });
            setAcked(true); setUsage(false);
          }} />
      )}
    </>
  );

  // Read-only while saving: the reload that follows replaces the text.
  return { editorProps: { editable: !!target && !saving, onChange, onSave: () => { void save(); }, resetKey }, dirty, bar, overlays,
    isDirty: () => dirtyRef.current, checkDisk };
}
