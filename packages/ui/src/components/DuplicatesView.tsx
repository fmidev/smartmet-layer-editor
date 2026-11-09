// The duplication report (spec §8.1): duplicate files, repeated blocks and variant groups, each ranked
// by the lines it saves, with the refactoring each offers (previewed and proven in RefactorDialog).
import { useEffect, useRef, useState } from "react";
import type { JsonPath } from "@smartmet-layer-editor/core";
import type { DuplicatesDto, RefactorRequest } from "@smartmet-layer-editor/server/dto";
import { api, onServerEvent } from "../api";
import { formatRoute } from "../route";
import { useRefactor } from "./RefactorDialog";

type Block = DuplicatesDto["blocks"][number];

const bySaving = <T extends { savingLines: number; savingBytes: number }>(xs: T[]): T[] =>
  [...xs].sort((a, b) => b.savingLines - a.savingLines || b.savingBytes - a.savingBytes);

const showPath = (p: JsonPath): string => p.map((s) => (typeof s === "number" ? `[${s}]` : `.${s}`)).join("") || "(whole file)";

const Saving = ({ lines, bytes }: { lines: number; bytes: number }) => <span className="note saving">saves {lines} lines ({bytes} bytes)</span>;

const FileLink = ({ file }: { file: string }) => {
  const product = /\/products\//.test(file);
  return <a href={formatRoute(product ? { view: "product", file } : { view: "file", file })}>{file}</a>;
};

/**
 * A default name for a new include of a block: in the customer's layers/ when every occurrence is in one
 * customer, else in the root's resources/layers/; named after the block's last key and its hash.
 */
export function defaultIncludeName(block: Block): string {
  const last = [...(block.occurrences[0]?.path ?? [])].reverse().find((s): s is string => typeof s === "string");
  const stem = `${(last ?? "block").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "block"}-${block.hash.slice(0, 6)}`;
  const dirs = block.occurrences.map((o) => /^(.*?\/customers\/[^/]+)\//.exec(o.file)?.[1]);
  const first = dirs[0];
  if (first !== undefined && dirs.every((d) => d === first)) return `${first}/layers/${stem}.json`;
  const root = block.occurrences[0]?.file.split("/")[0] ?? "wms";
  return `${root}/resources/layers/${stem}.json`;
}

/** onRefactor undefined: refactoring is disabled (no actions shown). */
function BlockItem({ block, onRefactor }: { block: Block; onRefactor: ((r: RefactorRequest) => void) | undefined }) {
  const [name, setName] = useState(() => defaultIncludeName(block));
  return (
    <li className="dup-item">
      <div><strong>{block.occurrences.length} occurrences</strong> of a {block.lines}-line block <Saving lines={block.savingLines} bytes={block.savingBytes} /></div>
      <pre className="dup-block">{block.text}</pre>
      <ul>
        {block.occurrences.map((o) => (
          <li key={`${o.file}\0${JSON.stringify(o.path)}`}>
            <FileLink file={o.file} /> <code>{showPath(o.path)}</code>
            {block.existingInclude && onRefactor && (
              <> <button onClick={() => onRefactor({ kind: "use-include", args: { product: o.file, path: o.path, include: block.existingInclude! } })}>Use include…</button></>
            )}
          </li>
        ))}
      </ul>
      {block.existingInclude ? <p className="note">The same block is in <FileLink file={block.existingInclude} />: use it at each occurrence.</p> : onRefactor && (
        <div>
          <label>New include file{" "}
            <input value={name} size={60} spellCheck={false} onChange={(e) => setName(e.target.value.trim())} />
          </label>{" "}
          <button disabled={name === ""} onClick={() => onRefactor({ kind: "extract-include", args: { occurrences: block.occurrences, newFile: name } })}>Extract to include…</button>
        </div>
      )}
    </li>
  );
}

export function DuplicatesView() {
  const [dto, setDto] = useState<DuplicatesDto>();
  const [problem, setProblem] = useState<string>();
  const openRefactor = useRefactor();
  const seq = useRef(0);

  const load = () => {
    const n = ++seq.current;
    api<DuplicatesDto>("/api/duplicates").then((d) => { if (n === seq.current) { setProblem(undefined); setDto(d); } },
      (e: unknown) => { if (n === seq.current) setProblem(e instanceof Error ? e.message : String(e)); });
  };
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => { load(); return () => { seq.current++; }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // A change makes the report stale: asking again starts the new analysis, whose event fetches it again.
  useEffect(() => onServerEvent((e) => {
    if ((e.type === "analysis" && e.what === "report") || e.type === "changed" || e.type === "reconnected") loadRef.current();
  }), []);

  if (problem) return <p className="error" role="alert">{problem}</p>;
  if (!dto) return <p className="note">Loading the duplication report…</p>;

  const files = bySaving(dto.files), blocks = bySaving(dto.blocks), variants = bySaving(dto.variants);
  const refactor = (request: RefactorRequest, note?: string) => openRefactor?.({ request, ...(note ? { note } : {}) });
  const enabled = dto.refactorDisabled === undefined;
  const state = dto.failed ? "The last analysis failed; see the server log."
    : dto.indexing ? (dto.updating || dto.stale ? "Updating: the results below are from before the latest change." : "Analysing the checkout…")
    : dto.stale ? "The results may be out of date." : undefined;

  return (
    <div className="duplicates">
      <header className="phead">
        <h2>Duplication report</h2>
        <button onClick={load}>Refresh</button>
      </header>
      {state && <p className={dto.failed ? "error" : "note"} role={dto.failed ? "alert" : "status"}>{state}</p>}
      {enabled ? <p className="note">Nothing is changed until you preview a refactoring, see its proof and apply it.</p>
        : <p className="error refactor-disabled" role="alert">{dto.refactorDisabled}</p>}

      <section className="dup-section" aria-label="Duplicate files">
        <h3>Duplicate files ({files.length})</h3>
        {files.length === 0 ? <p className="note">None.</p> : (
          <ol>
            {files.map((g) => (
              <li key={g.files.join("\0")} className="dup-item">
                <div><strong>{g.files.length} identical files</strong> of {g.bytes} bytes <Saving lines={g.savingLines} bytes={g.savingBytes} /></div>
                <ul>{g.files.map((f) => <li key={f}><FileLink file={f} />{f === g.keep && <span className="note"> (kept: {g.reason})</span>}</li>)}</ul>
                {enabled && <button onClick={() => refactor(g.refactor)}>Consolidate…</button>}
              </li>
            ))}
          </ol>
        )}
      </section>

      <section className="dup-section" aria-label="Repeated blocks">
        <h3>Repeated blocks ({blocks.length})</h3>
        {blocks.length === 0 ? <p className="note">None.</p> : (
          <ol>{blocks.map((b) => <BlockItem key={b.hash} block={b} onRefactor={enabled ? (r) => refactor(r) : undefined} />)}</ol>
        )}
      </section>

      <section className="dup-section" aria-label="Variant groups">
        <h3>Variant groups ({variants.length})</h3>
        {variants.length === 0 ? <p className="note">None.</p> : (
          <ol>
            {variants.map((g) => {
              const qidNote = g.addsQids > 0 ? `This merge adds ${g.addsQids} qid${g.addsQids === 1 ? "" : "s"} to layers so that variants can override them; the proof will likely fail.` : undefined;
              return (
                <li key={g.products.join("\0")} className="dup-item">
                  <div><strong>{g.products.length} products</strong> differing at {g.differing.length} {g.differing.length === 1 ? "place" : "places"} <Saving lines={g.savingLines} bytes={g.savingBytes} /></div>
                  <ul>{g.products.map((p) => <li key={p}><FileLink file={p} /></li>)}</ul>
                  {g.differing.length > 0 && <p className="note">Differs at {g.differing.map((d) => showPath(d.path)).join(", ")}</p>}
                  {g.addsQids > 0 && <p className="note">Needs new qids: adds {g.addsQids} qid{g.addsQids === 1 ? "" : "s"}.</p>}
                  {g.blockers.length > 0 || !g.refactor
                    ? <div className="note">Cannot be merged: {g.blockers.length > 0 ? <ul>{g.blockers.map((b, i) => <li key={i}>{b}</li>)}</ul> : "no refactoring offered"}</div>
                    : enabled && <button onClick={() => refactor(g.refactor!, qidNote)}>Merge into variants…</button>}
                </li>
              );
            })}
          </ol>
        )}
      </section>

    </div>
  );
}
