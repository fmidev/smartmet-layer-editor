import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FileDto, IncludesDto, IssueDto } from "@smartmet-layer-editor/server/dto";
import type { CompletionDeps } from "../edit/completion";
import { api, ApiError } from "../api";
import { formatRoute, type Route } from "../route";
import { useEdit, type EditTarget } from "../edit/useEdit";
import { parseJsonDoc } from "@smartmet-layer-editor/core";
import { CodeView } from "./CodeView";
import { ScaleEditor } from "./ScaleEditor";
import { GriddingAdvisor } from "./GriddingAdvisor";
import { IssueList } from "./IssueList";
import { displayLineFor, type Change } from "./ProductView";

type FileRoute = Extract<Route, { view: "file" }>;

/** fromProduct: the product view the user came from (offers a private copy of a shared include). */
export function FileView({ route, change, onScrolled, fromProduct }: { route: FileRoute; change: Change; onScrolled?: (pos: number) => void; fromProduct?: string }) {
  const { file, line } = route;
  const [dto, setDto] = useState<FileDto>();
  const [problem, setProblem] = useState<string>();
  const [asFile, setAsFile] = useState(false);
  const [scale, setScale] = useState(false);
  const seq = useRef(0);

  const load = (): Promise<void> => {
    const n = ++seq.current;
    return api<FileDto>("/api/file", { file }).then((d) => {
      if (n !== seq.current) return;
      if (!edit.acceptLoad(d.hash)) return; // unsaved edits: never replaced by a newer file
      setProblem(undefined);
      setDto(d);
    }, (e: unknown) => {
      if (n !== seq.current) return;
      if (!edit.acceptLoad(undefined)) return;
      setDto(undefined);
      setProblem(e instanceof ApiError && e.status === 404 ? `File not found: ${file}` : e instanceof Error ? e.message : String(e));
    });
  };

  const loadRef = useRef(load);
  loadRef.current = load;
  const reload = useCallback(() => loadRef.current(), []);

  useEffect(() => {
    setDto(undefined); setProblem(undefined); setAsFile(false); setScale(false);
    load();
    return () => { seq.current++; };
  }, [file]); // eslint-disable-line react-hooks/exhaustive-deps

  const lastSeq = useRef(change.seq);
  useEffect(() => {
    if (change.seq === lastSeq.current) return;
    lastSeq.current = change.seq;
    load(); // usedBy/duplicates depend on other files, so any change may matter
  }, [change]); // eslint-disable-line react-hooks/exhaustive-deps

  const compact = dto?.kind === "json" && dto.compact && !asFile ? dto.compact : undefined;
  const text = compact ? compact.text : dto?.text;

  // Editable: the compact view of a JSON file, and CSS files as they are.
  const target = useMemo<EditTarget | undefined>(() => {
    if (!dto || dto.file !== file || dto.text === undefined || !dto.hash) return undefined;
    const base = { file, fileText: dto.text, hash: dto.hash, usedBy: dto.usedBy, product: fromProduct };
    if (dto.kind === "css") return { ...base, kind: "css", shownText: dto.text };
    if (compact) return { ...base, kind: "json", shownText: compact.text };
    return undefined;
  }, [dto, file, compact, fromProduct]);
  const edit = useEdit(target, reload);
  // Layer files (isobands, isolines, layer includes) get the product editor's schema completion and hover docs
  // where the edited object has a layer_type. json: names are looked up as in the product the user came from,
  // else the first product using the file; without one, member names only.
  const lookupProduct = fromProduct ?? dto?.usedBy?.[0]?.file;
  const schema = useMemo<CompletionDeps | undefined>(() => target?.kind !== "json" ? undefined
    : lookupProduct === undefined ? {} : { includes: (prefix: string) => api<IncludesDto>("/api/includes", { product: lookupProduct, prefix }) },
  [target, lookupProduct]);

  // Tied to the shown text, not the dto, so a refetch with equal content does not scroll again.
  const lineTarget = useMemo(() => {
    if (text === undefined || line === undefined) return undefined;
    return compact ? displayLineFor(compact.sourceLines, line) : line;
  }, [text, line, compact !== undefined]); // eslint-disable-line react-hooks/exhaustive-deps
  const scrollTo = useMemo(() => lineTarget === undefined ? undefined : { line: lineTarget }, [lineTarget]);

  const issueLines = useMemo(() => {
    const m = new Map<number, IssueDto[]>();
    for (const i of dto?.issues ?? []) {
      if (i.line === undefined || (i.file ?? file) !== file) continue;
      const l = compact ? displayLineFor(compact.sourceLines, i.line) : i.line;
      const list = m.get(l);
      if (list) list.push(i); else m.set(l, [i]);
    }
    return m;
  }, [dto, compact, file]);

  // The definition of a gridded producer: the advisor adds parameters to it
  const isGridding = /^gridding\/[^/]+\.json$/.test(file);
  const [advisor, setAdvisor] = useState(false);
  useEffect(() => setAdvisor(false), [file]);
  const isScale = useMemo(() => dto?.kind === "json" && dto.text !== undefined && scaleFile(parseJsonDoc(dto.text).value), [dto]);

  if (problem) return <p className="error" role="alert">{problem}</p>;
  if (!dto) return <p className="note">Loading…</p>;

  return (
    <div className="fileview">
      <header className="phead">
        <h2>{file}</h2>
        {dto.kind === "json" && dto.compact && (
          <span className="toggle">
            <button aria-pressed={!asFile} disabled={edit.dirty} onClick={() => setAsFile(false)}>Compact</button>
            <button aria-pressed={asFile} disabled={edit.dirty} onClick={() => setAsFile(true)}>As in file</button>
          </span>
        )}
        {isScale && <button aria-pressed={scale} disabled={edit.dirty} onClick={() => setScale(!scale)}>Colour scale</button>}
        {isGridding && <button aria-pressed={advisor} disabled={edit.dirty} onClick={() => setAdvisor(!advisor)}>Add parameter</button>}
        {!scale && edit.bar}
      </header>
      {edit.overlays}
      <div className="pbody">
        <div className="code-pane">
          {advisor && isGridding && dto.text !== undefined && dto.hash ? <GriddingAdvisor file={file} text={dto.text} hash={dto.hash} onClose={() => setAdvisor(false)} />
          : scale ? <ScaleEditor target={{ file }} change={change} onClose={() => setScale(false)} />
          : text === undefined ? <p className="note">{dto.tooLarge ? "File too large to display" : "No text available"}</p> : (
            <CodeView text={text} highlightLine={lineTarget} lineNumbers={compact?.sourceLines} issueLines={issueLines} scrollTo={scrollTo} onScrolled={onScrolled}
              {...(target ? { ...edit.editorProps, schema } : {})} />
          )}
        </div>
        <aside className="links-pane">
          {dto.usedBy === undefined || dto.duplicates === undefined ? <p className="note">Used by and duplicates are available when indexing finishes.</p> : (
            <>
              <h3>Used by {dto.usedBy.length} products</h3>
              <ul>{dto.usedBy.map((p) => (
                <li key={p.file}><a href={formatRoute({ view: "product", file: p.file, mode: "resolved" })}>{p.name}</a></li>
              ))}</ul>
              {dto.duplicates.length > 0 && (
                <>
                  <h3>Same content as</h3>
                  <ul>{dto.duplicates.map((f) => <li key={f}><a href={formatRoute({ view: "file", file: f })}>{f}</a></li>)}</ul>
                </>
              )}
            </>
          )}
        </aside>
      </div>
      <IssueList issues={dto.issues} productFile={file} />
    </div>
  );
}

/** An isoband / isoline layer, or an array of bands (objects with lolimit, hilimit or value). */
function scaleFile(v: unknown): boolean {
  if (Array.isArray(v)) return v.length > 0 && v.every((b) => b !== null && typeof b === "object" && ("lolimit" in b || "hilimit" in b || "value" in b));
  if (v === null || typeof v !== "object") return false;
  const t = (v as { layer_type?: unknown }).layer_type;
  return t === "isoband" || t === "isoline";
}
