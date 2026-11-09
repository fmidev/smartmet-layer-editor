import { useEffect, useMemo, useState } from "react";
import type { GitDiffDto } from "@smartmet-layer-editor/server/dto";
import { api } from "../api";
import { lineDiff, type DiffRow } from "../edit/session";

/** Changed rows with up to `context` unchanged lines around them; null marks skipped lines. */
export function hunks(rows: DiffRow[], context = 3): (DiffRow | null)[] {
  const keep = new Array<boolean>(rows.length).fill(false);
  rows.forEach((r, i) => { if (r.kind !== "same") for (let k = Math.max(0, i - context); k <= Math.min(rows.length - 1, i + context); k++) keep[k] = true; });
  const out: (DiffRow | null)[] = [];
  rows.forEach((r, i) => { if (keep[i]) out.push(r); else if (out.length === 0 || out[out.length - 1] !== null) out.push(null); });
  return out;
}

/** A side-by-side diff table; null rows are skipped unchanged lines. */
export function DiffTable({ rows, left, right }: { rows: (DiffRow | null)[]; left: string; right: string }) {
  return (
    <table className="diff">
      <thead><tr><th>{left}</th><th>{right}</th></tr></thead>
      <tbody>{rows.map((r, i) => r === null
        ? <tr key={i} className="diff-skip"><td>…</td><td>…</td></tr>
        : <tr key={i} className={`diff-${r.kind}`}><td><pre>{r.left ?? ""}</pre></td><td><pre>{r.right ?? ""}</pre></td></tr>)}
      </tbody>
    </table>
  );
}

/** The rows of a file's change: a missing side (a new or deleted file) is all additions or deletions. */
export function fileDiffRows(old: string | undefined, now: string | undefined): DiffRow[] {
  if (old === undefined && now === undefined) return [];
  if (old === undefined) return now!.split("\n").map((l): DiffRow => ({ kind: "add", right: l }));
  if (now === undefined) return old.split("\n").map((l): DiffRow => ({ kind: "del", left: l }));
  return lineDiff(old, now);
}

/** GET /api/git/diff of one file against HEAD, changed regions with 3 lines of context. */
export function DiffView({ file, onClose }: { file: string; onClose?: () => void }) {
  const [dto, setDto] = useState<GitDiffDto>();
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    let live = true;
    setDto(undefined); setProblem(undefined);
    api<GitDiffDto>("/api/git/diff", { file }).then((d) => { if (live) setDto(d); },
      (e: unknown) => { if (live) setProblem(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [file]);
  const rows = useMemo(() => dto && !dto.binary && !dto.tooLarge ? hunks(fileDiffRows(dto.old, dto.new)) : undefined, [dto]);
  return (
    <section className="git-diff" aria-label={`Diff of ${file}`}>
      <div className="git-diff-head">
        <strong>{file}</strong>
        {onClose && <button onClick={onClose}>Close diff</button>}
      </div>
      {problem ? <p className="error" role="alert">{problem}</p>
        : !dto ? <p className="note">Loading…</p>
        : dto.binary ? <p className="note">Binary file: no text diff.</p>
        : dto.tooLarge ? <p className="note">The file is too large to show a diff.</p>
        : rows && rows.every((r) => r === null) ? <p className="note">No differences.</p>
        : rows && <DiffTable rows={rows} left={dto.old === undefined ? "HEAD (no file)" : "HEAD"} right={dto.new === undefined ? "Working file (deleted)" : "Working file"} />}
    </section>
  );
}
