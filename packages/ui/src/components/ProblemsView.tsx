import { useEffect, useMemo, useRef, useState } from "react";
import type { ProblemsDto } from "@smartmet-layer-editor/server/dto";
import { api } from "../api";
import { formatRoute } from "../route";
import type { Change } from "./ProductView";

type Row = ProblemsDto["products"][number];
type Key = "name" | "errors" | "warnings" | "codes";

const topCodes = (r: Row) => Object.entries(r.codes).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3);

export function ProblemsView({ change }: { change: Change }) {
  const [dto, setDto] = useState<ProblemsDto>();
  const [problem, setProblem] = useState<string>();
  const [sort, setSort] = useState<{ key: Key; dir: 1 | -1 }>({ key: "errors", dir: -1 });
  const [code, setCode] = useState("");
  const seq = useRef(0);

  const load = () => {
    const n = ++seq.current;
    api<ProblemsDto>("/api/problems").then((d) => { if (n === seq.current) { setProblem(undefined); setDto(d); } },
      (e: unknown) => { if (n === seq.current) setProblem(e instanceof Error ? e.message : String(e)); });
  };
  useEffect(() => { load(); return () => { seq.current++; }; }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const lastSeq = useRef(change.seq);
  useEffect(() => {
    if (change.seq === lastSeq.current) return;
    lastSeq.current = change.seq;
    load();
  }, [change]); // eslint-disable-line react-hooks/exhaustive-deps

  const allCodes = useMemo(() => [...new Set((dto?.products ?? []).flatMap((r) => Object.keys(r.codes)))].sort(), [dto]);
  const activeCode = allCodes.includes(code) ? code : ""; // the selected code may vanish after a refetch
  const rows = useMemo(() => {
    const value = (r: Row): string | number => sort.key === "name" ? r.name : sort.key === "errors" ? r.errors ?? 0
      : sort.key === "warnings" ? r.warnings ?? 0 : topCodes(r).map(([c]) => c).join(",");
    return (dto?.products ?? [])
      .filter((r) => (r.errors ?? 0) + (r.warnings ?? 0) > 0)
      .filter((r) => !activeCode || (r.codes as Record<string, number>)[activeCode] !== undefined)
      .sort((a, b) => {
        const x = value(a), y = value(b);
        return (x < y ? -1 : x > y ? 1 : a.name.localeCompare(b.name)) * sort.dir;
      });
  }, [dto, sort, activeCode]);

  if (problem) return <p className="error" role="alert">{problem}</p>;
  if (!dto) return <p className="note">Loading…</p>;

  const head = (key: Key, label: string) => (
    <th aria-sort={sort.key === key ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>
      <button onClick={() => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : key === "name" || key === "codes" ? 1 : -1 }))}>
        {label}{sort.key === key ? (sort.dir === 1 ? " ▲" : " ▼") : ""}
      </button>
    </th>
  );
  return (
    <div className="problems">
      <h2>Problems</h2>
      {dto.updating ? <p className="note">Updating; showing the previous results.</p>
        : dto.indexing && <p className="note">Indexing is not finished; the list is incomplete.</p>}
      {dto.failed && <p className="note error">Indexing failed; see the server log. The list may be out of date.</p>}
      <label>Code{" "}
        <select value={activeCode} onChange={(e) => setCode(e.target.value)}>
          <option value="">All</option>
          {allCodes.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </label>
      <table>
        <thead><tr>{head("name", "Product")}{head("errors", "Errors")}{head("warnings", "Warnings")}{head("codes", "Top codes")}</tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.file}>
              <td><a href={formatRoute({ view: "product", file: r.file, mode: "resolved" })}>{r.name}</a></td>
              <td>{r.errors ?? 0}</td>
              <td>{r.warnings ?? 0}</td>
              <td>{topCodes(r).map(([c, n]) => `${c} (${n})`).join(", ")}{r.failure && <div className="note error">{r.failure}</div>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length === 0 && <p className="note">No problems.</p>}
    </div>
  );
}
