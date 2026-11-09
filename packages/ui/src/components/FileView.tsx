import { useEffect, useMemo, useRef, useState } from "react";
import type { FileDto, IssueDto } from "@smartmet-layer-editor/server/dto";
import { api, ApiError } from "../api";
import { formatRoute, type Route } from "../route";
import { CodeView } from "./CodeView";
import { IssueList } from "./IssueList";
import { displayLineFor, type Change } from "./ProductView";

type FileRoute = Extract<Route, { view: "file" }>;

export function FileView({ route, change, onScrolled }: { route: FileRoute; change: Change; onScrolled?: (pos: number) => void }) {
  const { file, line } = route;
  const [dto, setDto] = useState<FileDto>();
  const [problem, setProblem] = useState<string>();
  const [asFile, setAsFile] = useState(false);
  const seq = useRef(0);

  const load = () => {
    const n = ++seq.current;
    api<FileDto>("/api/file", { file }).then((d) => {
      if (n !== seq.current) return;
      setProblem(undefined);
      setDto(d);
    }, (e: unknown) => {
      if (n !== seq.current) return;
      setDto(undefined);
      setProblem(e instanceof ApiError && e.status === 404 ? `File not found: ${file}` : e instanceof Error ? e.message : String(e));
    });
  };

  useEffect(() => {
    setDto(undefined); setProblem(undefined); setAsFile(false);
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

  // Tied to the shown text, not the dto, so a refetch with equal content does not scroll again.
  const target = useMemo(() => {
    if (text === undefined || line === undefined) return undefined;
    return compact ? displayLineFor(compact.sourceLines, line) : line;
  }, [text, line, compact !== undefined]); // eslint-disable-line react-hooks/exhaustive-deps
  const scrollTo = useMemo(() => target === undefined ? undefined : { line: target }, [target]);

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

  if (problem) return <p className="error" role="alert">{problem}</p>;
  if (!dto) return <p className="note">Loading…</p>;

  return (
    <div className="fileview">
      <header className="phead">
        <h2>{file}</h2>
        {dto.kind === "json" && dto.compact && (
          <span className="toggle">
            <button aria-pressed={!asFile} onClick={() => setAsFile(false)}>Compact</button>
            <button aria-pressed={asFile} onClick={() => setAsFile(true)}>As in file</button>
          </span>
        )}
      </header>
      <div className="pbody">
        <div className="code-pane">
          {text === undefined ? <p className="note">{dto.tooLarge ? "File too large to display" : "No text available"}</p> : (
            <CodeView text={text} highlightLine={target} lineNumbers={compact?.sourceLines} issueLines={issueLines} scrollTo={scrollTo} onScrolled={onScrolled} />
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
