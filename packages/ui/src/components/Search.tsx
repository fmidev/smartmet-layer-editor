import { useEffect, useState } from "react";
import type { SearchDto, StatusDto } from "@tessera/server/dto";
import { api } from "../api";
import { formatRoute } from "../route";

type Hit = SearchDto["hits"][number];
const KINDS: Hit["kind"][] = ["customer", "product", "file"];
const TITLES = { customer: "Customers", product: "Products", file: "Files" };

function open(h: Hit) {
  if (!h.file) return;
  window.location.hash = formatRoute(h.kind === "product" ? { view: "product", file: h.file } : { view: "file", file: h.file });
}

export function Search({ index }: { index: StatusDto["index"] | undefined }) {
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<Hit[]>([]);
  const [active, setActive] = useState(0);
  const [error, setError] = useState<string>();
  const building = index?.state === "building";

  useEffect(() => {
    if (building || !q.trim()) { setHits([]); setError(undefined); return; }
    let stale = false;
    const t = setTimeout(() => {
      api<SearchDto>("/api/search", { q: q.trim(), limit: "50" }).then(
        (r) => { if (!stale) { setHits(KINDS.flatMap((k) => r.hits.filter((h) => h.kind === k)).slice(0, 50)); setActive(0); setError(undefined); } },
        (e: unknown) => { if (!stale) setError(e instanceof Error ? e.message : String(e)); },
      );
    }, 200);
    return () => { stale = true; clearTimeout(t); };
  }, [q, building]);

  if (building) return <div className="search note">Search is available when indexing finishes ({index!.done} / {index!.total})</div>;

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, hits.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Enter" && hits[active]) open(hits[active]);
  };

  return (
    <div className="search">
      <input type="search" role="searchbox" placeholder="Search products, layers, files" value={q}
        onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} />
      {error && <div className="note error">{error}</div>}
      {hits.length > 0 && (
        <div className="hits">
          {KINDS.map((k) => {
            const group = hits.map((h, i) => ({ h, i })).filter(({ h }) => h.kind === k);
            return group.length === 0 ? null : (
              <section key={k}>
                <h3>{TITLES[k]}</h3>
                {group.map(({ h, i }) => (
                  <div key={i} className={`hit${i === active ? " active" : ""}`} onClick={() => open(h)}>
                    <span className="label">{h.label}</span> <span className="field">{h.field}</span> <span className="value">{h.value}</span>
                  </div>
                ))}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
