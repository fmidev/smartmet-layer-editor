// The refactoring dialog (spec §8.3, §8.4): the full diff and the equivalence proof before anything is
// written; Apply only when the proof holds; afterwards the SmartMet Server check, Undo when it differs,
// and a handoff to the git panel to commit this refactoring on its own.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  BatchEditRequest, ConflictDto, EditPreviewDto, ProofDto, RefactorApplyResponse, RefactorCheckEvent, RefactorPreviewDto, RefactorRequest, WriteFailedDto,
} from "@smartmet-layer-editor/server/dto";
import { onServerEvent, post } from "../api";
import { notifyWritten, saveBatch, undoRedo } from "../edit/session";
import { formatRoute, gitHandoff, parseRoute } from "../route";
import { DiffTable, fileDiffRows, hunks } from "./DiffView";

type Answer = { status: number; body: unknown };

/** The client's limit for the server check's event (the server reports within about 90 s plus reads). */
export const CHECK_TIMEOUT_MS = 150_000;

/** Retry delays after a 503 "analysis-updating": about a minute in all. */
const RETRY_DELAYS = [1000, 2000, 4000, 8000, 15000, 15000, 15000];

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const reasonOf = (b: unknown, status: number): string => {
  const x = b as { reason?: unknown; error?: unknown } | undefined;
  return typeof x?.reason === "string" ? x.reason : typeof x?.error === "string" ? x.error : `Request failed (${status})`;
};
const isUpdating = (r: Answer) => r.status === 503;

type ApplyState =
  | { s: "idle" }
  | { s: "applying"; retrying?: boolean }
  | { s: "failed"; message: string; again?: boolean }
  | { s: "applied"; response: RefactorApplyResponse; undo?: { busy?: boolean; done?: boolean; error?: string } };

function ProofResult({ proof }: { proof: ProofDto }) {
  if (proof.ok) return <p className="proof-ok" role="status">✓ {proof.checked} products and variants identical</p>;
  return (
    <div className="error" role="alert">
      <p>✗ The equivalence proof found differences ({proof.checked} products and variants checked): this refactoring cannot be applied.</p>
      <ul className="proof-differences">
        {proof.differences.map((d, i) => (
          <li key={i}><code>{d.product}</code>{d.variant !== undefined && <> (variant <code>{d.variant}</code>)</>}: {d.what}: {d.detail}</li>
        ))}
      </ul>
    </div>
  );
}

function FileDiff({ file, old, now }: { file: string; old?: string; now?: string }) {
  const rows = useMemo(() => hunks(fileDiffRows(old, now)), [old, now]);
  return (
    <section className="git-diff" aria-label={`Diff of ${file}`}>
      <div className="git-diff-head">
        <strong>{file}</strong>
        {old === undefined && <span className="note"> (new file)</span>}
        {now === undefined && <span className="note"> (deleted)</span>}
      </div>
      {rows.every((r) => r === null) ? <p className="note">No differences.</p>
        : <DiffTable rows={rows} left={old === undefined ? "Before (no file)" : "Before"} right={now === undefined ? "After (deleted)" : "After"} />}
    </section>
  );
}

function ServerCheck({ response, check, timedOut }: { response: RefactorApplyResponse; check?: RefactorCheckEvent; timedOut: boolean }) {
  if (response.serverCheck.status === "skipped") return <p className="note">Server check skipped: {response.serverCheck.reason}.</p>;
  if (!check && timedOut) return <p className="error" role="alert">The server check did not report within {CHECK_TIMEOUT_MS / 1000} s: compare the preview yourself, or undo.</p>;
  if (!check) return <p className="note" role="status">Checking against the SmartMet Server… (this can take up to 90 s)</p>;
  const extra = <>
    {check.truncated && <p className="note">The stage-4 output of {check.checked} of {check.total} affected layers was compared.</p>}
    {check.note && <p className="note">{check.note}</p>}
  </>;
  if (check.ok) return <div role="status"><p className="proof-ok">✓ The SmartMet Server publishes {check.total} layers identically.</p>{extra}</div>;
  return (
    <div className="error" role="alert">
      {check.error ? <p>The server check could not complete: {check.error}</p> : <p>The SmartMet Server publishes something different after the refactoring:</p>}
      {check.differences.length > 0 && (
        <ul className="proof-differences">{check.differences.map((d, i) => <li key={i}><code>{d.layer}</code>: {d.what}: {d.detail}</li>)}</ul>
      )}
      {extra}
    </div>
  );
}

export function RefactorDialog({ request, note, onClose }: {
  request: RefactorRequest;
  /** shown above the proof, e.g. that a merge needs added qids and will likely fail */
  note?: string;
  onClose: () => void;
}) {
  const [preview, setPreview] = useState<RefactorPreviewDto>();
  const [loading, setLoading] = useState<{ retrying: boolean }>();
  const [problem, setProblem] = useState<string>();
  const [apply, setApply] = useState<ApplyState>({ s: "idle" });
  const [checks, setChecks] = useState<Record<string, RefactorCheckEvent>>({});
  const [timedOut, setTimedOut] = useState(false);
  const [moved, setMoved] = useState<{ from: string; to?: string }>();
  const live = useRef(true);
  const seq = useRef(0);

  // Before Apply is pressed: the check's event can only follow the apply answer, but is kept by plan.
  useEffect(() => onServerEvent((e) => {
    if (e.type === "refactor-check") setChecks((c) => ({ ...c, [e.planId]: e }));
  }), []);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);

  /** Posts, retrying 503 answers for about a minute; undefined when superseded or closed. */
  const withRetry = async (n: number, send: () => Promise<Answer>, retrying: () => void): Promise<Answer | undefined> => {
    for (let i = 0; ; i++) {
      const r = await send();
      if (!live.current || n !== seq.current) return undefined;
      if (!isUpdating(r) || i >= RETRY_DELAYS.length) return r;
      retrying();
      await new Promise((res) => setTimeout(res, RETRY_DELAYS[i]));
      if (!live.current || n !== seq.current) return undefined;
    }
  };

  const load = async () => {
    const n = ++seq.current;
    setPreview(undefined); setProblem(undefined); setApply({ s: "idle" }); setLoading({ retrying: false });
    try {
      const r = await withRetry(n, () => post<unknown>("/api/refactor/preview", request), () => setLoading({ retrying: true }));
      if (!r) return;
      setLoading(undefined);
      if (r.status === 200) setPreview(r.body as RefactorPreviewDto);
      else if (isUpdating(r)) setProblem("The checkout is still being analysed; try again in a moment.");
      else setProblem(reasonOf(r.body, r.status));
    } catch (e) {
      if (live.current && n === seq.current) { setLoading(undefined); setProblem(errorText(e)); }
    }
  };

  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const doApply = async () => {
    if (!preview) return;
    const n = seq.current;
    setApply({ s: "applying" });
    try {
      const r = await withRetry(n, () => post<unknown>("/api/refactor/apply", { planId: preview.planId }), () => setApply({ s: "applying", retrying: true }));
      if (!r) return;
      const b = r.body as { error?: string } | undefined;
      if (r.status === 200) {
        const response = r.body as RefactorApplyResponse;
        notifyWritten(response);
        setApply({ s: "applied", response });
        followOpenProduct(preview);
      } else if (r.status === 409 && b?.error === "conflict") {
        setApply({ s: "failed", message: `${(r.body as ConflictDto).file} changed since the preview; nothing was written.`, again: true });
      } else if (r.status === 409) {
        setApply({ s: "failed", message: `${reasonOf(r.body, r.status)}; nothing was written.`, again: true });
      } else if (r.status === 404) {
        setApply({ s: "failed", message: "The preview has expired; nothing was written.", again: true });
      } else if (r.status === 422 && b?.error === "proof-failed") {
        setPreview({ ...preview, proof: (r.body as { proof: ProofDto }).proof });
        setApply({ s: "failed", message: "The proof fails now; nothing was written.", again: true });
      } else if (r.status === 500 && b?.error === "write-failed") {
        const w = r.body as WriteFailedDto;
        setApply({ s: "failed", message: `Writing ${w.file} failed${w.written?.length ? ` after writing ${w.written.join(", ")}` : ""}; see the server log.` });
      } else if (isUpdating(r)) {
        setApply({ s: "failed", message: "The checkout is still being analysed; nothing was written. Try again in a moment." });
      } else setApply({ s: "failed", message: reasonOf(r.body, r.status) });
    } catch (e) {
      if (live.current && n === seq.current) setApply({ s: "failed", message: errorText(e) });
    }
  };

  /** The open product deleted by the refactoring (a merge): show the product it went into. */
  const followOpenProduct = (p: RefactorPreviewDto) => {
    const r = parseRoute(window.location.hash);
    if (r.view !== "product" || !p.diff.some((d) => d.file === r.file && d.new === undefined)) return;
    const created = p.diff.filter((d) => d.old === undefined && d.new !== undefined).map((d) => d.file);
    const to = created.find((f) => /\/products\//.test(f));
    setMoved({ from: r.file, ...(to !== undefined ? { to } : {}) });
    if (to !== undefined) window.location.hash = formatRoute({ view: "product", file: to });
  };

  const doUndo = async (response: RefactorApplyResponse) => {
    setApply({ s: "applied", response, undo: { busy: true } });
    const r = await undoRedo("undo", response.undoId);
    if (!live.current) return;
    setApply({ s: "applied", response, undo: r.ok ? { done: true } : { error: r.message } });
  };

  const commit = () => {
    if (!preview) return;
    window.location.hash = formatRoute(gitHandoff(preview.diff.map((d) => d.file), preview.title));
    onClose();
  };

  const applied = apply.s === "applied" ? apply : undefined;
  const check = applied && applied.response.serverCheck.status === "pending" && preview ? checks[preview.planId] : undefined;
  const waiting = applied !== undefined && applied.response.serverCheck.status === "pending" && check === undefined;
  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(() => setTimedOut(true), CHECK_TIMEOUT_MS);
    return () => clearTimeout(t);
  }, [waiting]);
  const offerUndo = applied && !applied.undo?.done && applied.response.undoId !== "" && ((check !== undefined && !check.ok) || (waiting && timedOut));
  const canApply = preview?.proof.ok === true && apply.s === "idle";

  return (
    <div className="dialog-backdrop">
      <div className="dialog wide refactor-dialog" role="dialog" aria-modal="true" aria-labelledby="refactor-title">
        <h3 id="refactor-title">{preview?.title ?? "Refactoring"}</h3>
        <div className="dialog-body">
          {loading && <p className="note" role="status">{loading.retrying ? "Analysing the checkout… retrying" : "Planning and proving…"}</p>}
          {problem && <p className="error" role="alert">{problem}</p>}
          {preview && <>
            {note && <p className="note">{note}</p>}
            <ProofResult proof={preview.proof} />
            {preview.diff.map((d) => <FileDiff key={d.file} file={d.file} {...(d.old !== undefined ? { old: d.old } : {})} {...(d.new !== undefined ? { now: d.new } : {})} />)}
          </>}
          {apply.s === "applying" && <p className="note" role="status">{apply.retrying ? "Analysing the checkout… retrying" : "Applying…"}</p>}
          {apply.s === "failed" && <p className="error" role="alert">{apply.message}</p>}
          {applied && <>
            <p role="status">Applied as one undoable change.</p>
            {moved && <p className="note">This refactoring deleted the open product <code>{moved.from}</code>{moved.to !== undefined
              ? <>; it is now a variant of <a href={formatRoute({ view: "product", file: moved.to })}>{moved.to}</a>, shown instead.</> : "."}</p>}
            <ServerCheck response={applied.response} check={check} timedOut={timedOut} />
            {applied.undo?.done && <p className="note" role="status">Undone: the files are as before the refactoring.</p>}
            {applied.undo?.error && <p className="error" role="alert">{applied.undo.error}</p>}
          </>}
        </div>
        <div className="dialog-buttons">
          {preview && !applied && <button disabled={!canApply} title={preview && !preview.proof.ok ? "The proof failed: this refactoring cannot be applied" : undefined}
            onClick={() => void doApply()}>Apply</button>}
          {apply.s === "failed" && apply.again && <button onClick={() => void load()}>Preview again</button>}
          {offerUndo && <button disabled={applied.undo?.busy} onClick={() => void doUndo(applied.response)}>Undo</button>}
          {applied && !applied.undo?.done && <button disabled={waiting && !timedOut} onClick={commit}
            title={waiting && !timedOut ? "Wait for the SmartMet Server check: it may offer Undo" : undefined}>Commit this refactoring</button>}
          <button autoFocus onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

/**
 * An edit that changes the output (an editor suggestion): its diff before anything is written, then Apply as
 * one undoable change. No equivalence proof: the change is meant to show.
 */
export function EditPreviewDialog({ edit, title, note, onClose }: { edit: BatchEditRequest; title: string; note?: string; onClose: () => void }) {
  const [preview, setPreview] = useState<EditPreviewDto>();
  const [problem, setProblem] = useState<string>();
  const [state, setState] = useState<{ s: "idle" } | { s: "applying" } | { s: "applied"; undoId: string; undone?: boolean; error?: string } | { s: "failed"; message: string }>({ s: "idle" });
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const load = async () => {
    setPreview(undefined); setProblem(undefined); setState({ s: "idle" });
    try {
      const r = await post<unknown>("/api/edit/preview", edit);
      if (!live.current) return;
      const b = r.body as { error?: string } | undefined;
      if (r.status === 200) setPreview(r.body as EditPreviewDto);
      else if (r.status === 409 && b?.error === "conflict") setProblem(`${(r.body as ConflictDto).file} changed since the suggestion was made; reload the product and look again.`);
      else setProblem(reasonOf(r.body, r.status));
    } catch (e) { if (live.current) setProblem(errorText(e)); }
  };
  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const doApply = async () => {
    setState({ s: "applying" });
    const out = await saveBatch(edit);
    if (!live.current) return;
    if (out.kind === "saved") setState({ s: "applied", undoId: out.response.undoId });
    else setState({ s: "failed", message: out.kind === "conflict" ? `${out.conflict.file} changed meanwhile; nothing was written.` : out.kind === "refused" ? out.reason : out.message });
  };
  const doUndo = async (undoId: string) => {
    const r = await undoRedo("undo", undoId);
    if (!live.current) return;
    setState(r.ok ? { s: "applied", undoId, undone: true } : { s: "applied", undoId, error: r.message });
  };
  return (
    <div className="dialog-backdrop">
      <div className="dialog wide refactor-dialog" role="dialog" aria-modal="true" aria-labelledby="edit-preview-title">
        <h3 id="edit-preview-title">{title}</h3>
        <div className="dialog-body">
          {note && <p className="note">{note}</p>}
          {!preview && !problem && <p className="note" role="status">Preparing the change…</p>}
          {problem && <p className="error" role="alert">{problem}</p>}
          {preview && (preview.files.length === 0 ? <p className="note">The change is already there: nothing to write.</p>
            : preview.files.map((f) => <FileDiff key={f.file} file={f.file} {...(f.before !== undefined ? { old: f.before } : {})} now={f.after} />))}
          {state.s === "applying" && <p className="note" role="status">Applying…</p>}
          {state.s === "failed" && <p className="error" role="alert">{state.message}</p>}
          {state.s === "applied" && (state.undone ? <p className="note" role="status">Undone: the files are as before.</p>
            : <p role="status">Applied as one undoable change; the preview shows it after the next render.</p>)}
          {state.s === "applied" && state.error && <p className="error" role="alert">{state.error}</p>}
        </div>
        <div className="dialog-buttons">
          {preview && state.s === "idle" && preview.files.length > 0 && <button onClick={() => void doApply()}>Apply</button>}
          {state.s === "applied" && !state.undone && state.undoId !== "" && <button onClick={() => void doUndo(state.undoId)}>Undo</button>}
          <button autoFocus onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

/** What a suggestion or a report item opens: the dialog hosted by RefactorHost (a refactoring, or an edit to preview). */
export type RefactorOpen = { request: RefactorRequest; note?: string } | { edit: BatchEditRequest; title: string; note?: string };
const RefactorContext = createContext<((r: RefactorOpen) => void) | undefined>(undefined);
/** Opens the refactoring dialog of the nearest RefactorHost (undefined outside one). */
export const useRefactor = (): ((r: RefactorOpen) => void) | undefined => useContext(RefactorContext);

/**
 * Hosts the refactoring dialog above the views (App level), so it outlives the view it was opened from:
 * an applied merge may delete the open product, and the server check, Undo and Commit must stay.
 */
export function RefactorHost({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<RefactorOpen & { n: number }>();
  const n = useRef(0);
  const show = useCallback((r: RefactorOpen) => setOpen({ ...r, n: ++n.current }), []);
  return (
    <RefactorContext.Provider value={show}>
      {children}
      {open && ("request" in open
        ? <RefactorDialog key={open.n} request={open.request} {...(open.note !== undefined ? { note: open.note } : {})} onClose={() => setOpen(undefined)} />
        : <EditPreviewDialog key={open.n} edit={open.edit} title={open.title} {...(open.note !== undefined ? { note: open.note } : {})} onClose={() => setOpen(undefined)} />)}
    </RefactorContext.Provider>
  );
}
