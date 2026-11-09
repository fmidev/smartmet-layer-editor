import { useEffect, useState } from "react";
import type { SearchDto, StatusDto } from "@smartmet-layer-editor/server/dto";
import { api } from "../api";
import { formatRoute } from "../route";

type Hit = SearchDto["hits"][number];
const KINDS: Hit["kind"][] = ["customer", "product", "file"];
const TITLES = { customer: "Customers", product: "Products", file: "Files" };

const routeOf = (h: Hit & { file: string }) => formatRoute(h.kind === "product" ? { view: "product", file: h.file } : { view: "file", file: h.file });

function open(h: Hit) {
  if (h.file) window.location.hash = routeOf({ ...h, file: h.file });
}

export function Search({ index }: { index: StatusDto["index"] | undefined }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string>();
  // Usable once the first index exists; a rebuild serves the previous one meanwhile (ruling R5).
  const unavailable = index?.builtAt === undefined;
  const updating = !unavailable && index?.state === "building";
  const openable = (i: number) => hits[i]?.file !== undefined;
  const first = hits.findIndex((h) => h.file !== undefined);

  useEffect(() => {
    if (unavailable || !q.trim()) { setHits([]); setError(undefined); return; }
    let stale = false;
    const t = setTimeout(() => {
      api<SearchDto>("/api/search", { q: q.trim(), limit: "50" }).then(
        (r) => { if (!stale) { setHits(KINDS.flatMap((k) => r.hits.filter((h) => h.kind === k)).slice(0, 50)); setActive(KINDS.flatMap((k) => r.hits.filter((h) => h.kind === k)).findIndex((h) => h.file !== undefined)); setError(undefined); } },
        (e: unknown) => { if (!stale) setError(e instanceof Error ? e.message : String(e)); },
      );
    }, 200);
    return () => { stale = true; clearTimeout(t); };
  }, [q, unavailable, index?.builtAt]); // a finished rebuild refreshes the hits

  const onKey = (e: React.KeyboardEvent) => {
    const step = (d: 1 | -1) => {
      for (let i = active + d; i >= 0 && i < hits.length; i += d) if (openable(i)) return i;
      return active;
    };
    if (e.key === "ArrowDown") { e.preventDefault(); setActive(active < 0 ? first : step(1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive(step(-1)); }
    else if (e.key === "Enter") { const h = hits[active >= 0 ? active : first]; if (h) open(h); }
  };

  return (
    <div className="search">
      <input type="search" role="searchbox" placeholder="Search products, layers, files" value={q} disabled={unavailable}
        onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} />
      {unavailable && (index?.state === "failed" ? <div className="note error">Indexing failed; see the server log</div>
        : <div className="note">Search is available when indexing finishes ({index?.done ?? 0} / {index?.total ?? 0})</div>)}
      {updating && <div className="note">updating…</div>}
      {error && <div className="note error">{error}</div>}
      {hits.length > 0 && (
        <div className="hits">
          {KINDS.map((k) => {
            const group = hits.map((h, i) => ({ h, i })).filter(({ h }) => h.kind === k);
            return group.length === 0 ? null : (
              <section key={k}>
                <h3>{TITLES[k]}</h3>
                {group.map(({ h, i }) => {
                  const body = <><span className="label">{h.label}</span> <span className="field">{h.field}</span> <span className="value">{h.value}</span></>;
                  return h.file
                    ? <a key={i} className={`hit${i === active ? " active" : ""}`} href={routeOf({ ...h, file: h.file })}>{body}</a>
                    : <div key={i} className="hit static">{body}</div>;
                })}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
