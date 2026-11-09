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

const PAGE = 25;
const PEEK = 5;

/** The first PEEK entries of a list, the rest behind a "+N more" button; `hidden` counts entries the server left out. */
function Peek<T>({ items, hidden = 0, render }: { items: T[]; hidden?: number; render: (x: T) => React.ReactNode }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, PEEK);
  return (
    <ul>
      {shown.map(render)}
      {!all && items.length > PEEK && <li><button className="link" onClick={() => setAll(true)}>+{items.length - PEEK + hidden} more</button></li>}
      {(all || items.length <= PEEK) && hidden > 0 && <li className="note">+{hidden} more not listed</li>}
    </ul>
  );
}

const STEP = 100;
const MAX_LIMIT = 2000;

/**
 * One section's list: PAGE entries at first, more on request; `total` is the server's count before it trimmed.
 * When the entries sent run out but `total` says there are more, `fetchMore` asks the server for a larger limit.
 */
function Pager<T>({ items, total, render, canFetch, fetchMore }: { items: T[]; total: number; render: (x: T) => React.ReactNode; canFetch: boolean; fetchMore: () => void }) {
  const [n, setN] = useState(PAGE);
  const shown = items.slice(0, n);
  const more = shown.length < items.length || (items.length < total && canFetch);
  const click = () => {
    if (n + PAGE > items.length && items.length < total && canFetch) fetchMore();
    setN(n + PAGE);
  };
  return (
    <>
      <ol>{shown.map(render)}</ol>
      <p className="note dup-count">{Math.min(shown.length, total)} of {total}
        {more && <> <button onClick={click}>Show {Math.min(PAGE, total - shown.length)} more</button></>}
      </p>
    </>
  );
}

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
      <div><strong>{block.occurrences.length + (block.more ?? 0)} occurrences</strong> of a {block.lines}-line block <Saving lines={block.savingLines} bytes={block.savingBytes} /></div>
      <pre className="dup-block">{block.text}</pre>
      <Peek items={block.occurrences} hidden={block.more ?? 0} render={(o) => (
        <li key={`${o.file}\0${JSON.stringify(o.path)}`}>
          <FileLink file={o.file} /> <code>{showPath(o.path)}</code>
          {block.existingInclude && onRefactor && (
            <> <button onClick={() => onRefactor({ kind: "use-include", args: { product: o.file, path: o.path, include: block.existingInclude! } })}>Use include…</button></>
          )}
        </li>
      )} />
      {block.existingInclude ? <p className="note">The same block is in <FileLink file={block.existingInclude} />: use it at each occurrence.</p> : onRefactor && (
        <div>
          <label>New include file{" "}
            <input value={name} size={60} spellCheck={false} onChange={(e) => setName(e.target.value.trim())} />
          </label>{" "}
          <button disabled={name === ""} onClick={() => onRefactor({ kind: "extract-include", args: { occurrences: block.allOccurrences ?? block.occurrences, newFile: name } })}>Extract to include…</button>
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
  const limit = useRef(STEP);

  const load = () => {
    const n = ++seq.current;
    api<DuplicatesDto>(`/api/duplicates?limit=${limit.current}`).then((d) => { if (n === seq.current) { setProblem(undefined); setDto(d); } },
      (e: unknown) => { if (n === seq.current) setProblem(e instanceof Error ? e.message : String(e)); });
  };
  const fetchMore = () => { limit.current = Math.min(MAX_LIMIT, limit.current + STEP); load(); };
  const canFetch = limit.current < MAX_LIMIT;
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
  const total = dto.totals ?? { files: files.length, blocks: blocks.length, variants: variants.length };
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
        {total.files === 0 ? <p className="note">None.</p> : (
          <Pager canFetch={canFetch} fetchMore={fetchMore} items={files} total={total.files} render={(g) => (
              <li key={g.files.join("\0")} className="dup-item">
                <div><strong>{g.files.length + (g.more ?? 0)} identical files</strong> of {g.bytes} bytes <Saving lines={g.savingLines} bytes={g.savingBytes} /></div>
                <Peek items={g.files} hidden={g.more ?? 0} render={(f) => <li key={f}><FileLink file={f} />{f === g.keep && <span className="note"> (kept: {g.reason})</span>}</li>} />
                {enabled && <button onClick={() => refactor(g.refactor)}>Consolidate…</button>}
              </li>
          )} />
        )}
      </section>

      <section className="dup-section" aria-label="Repeated blocks">
        <h3>Repeated blocks ({blocks.length})</h3>
        {total.blocks === 0 ? <p className="note">None.</p> : (
          <Pager canFetch={canFetch} fetchMore={fetchMore} items={blocks} total={total.blocks} render={(b) => <BlockItem key={b.hash} block={b} onRefactor={enabled ? (r) => refactor(r) : undefined} />} />
        )}
      </section>

      <section className="dup-section" aria-label="Variant groups">
        <h3>Variant groups ({variants.length})</h3>
        {total.variants === 0 ? <p className="note">None.</p> : (
          <Pager canFetch={canFetch} fetchMore={fetchMore} items={variants} total={total.variants} render={(g) => {
              const qidNote = g.addsQids > 0 ? `This merge adds ${g.addsQids} qid${g.addsQids === 1 ? "" : "s"} to layers so that variants can override them; the proof will likely fail.` : undefined;
              return (
                <li key={g.products.join("\0")} className="dup-item">
                  <div><strong>{g.products.length + (g.more ?? 0)} products</strong> differing at {g.differing.length + (g.moreDiffering ?? 0)} {g.differing.length + (g.moreDiffering ?? 0) === 1 ? "place" : "places"} <Saving lines={g.savingLines} bytes={g.savingBytes} /></div>
                  <Peek items={g.products} hidden={g.more ?? 0} render={(p) => <li key={p}><FileLink file={p} /></li>} />
                  {g.differing.length > 0 && <p className="note">Differs at {g.differing.map((d) => showPath(d.path)).join(", ")}{g.moreDiffering ? `, and ${g.moreDiffering} more` : ""}</p>}
                  {g.addsQids > 0 && <p className="note">Needs new qids: adds {g.addsQids} qid{g.addsQids === 1 ? "" : "s"}.</p>}
                  {g.blockers.length > 0 || !g.refactor
                    ? <div className="note">Cannot be merged: {g.blockers.length > 0 ? <ul>{g.blockers.map((b, i) => <li key={i}>{b}</li>)}</ul> : "no refactoring offered"}</div>
                    : enabled && <button onClick={() => refactor(g.refactor!, qidNote)}>Merge into variants…</button>}
                </li>
              );
            }} />
        )}
      </section>

    </div>
  );
}
