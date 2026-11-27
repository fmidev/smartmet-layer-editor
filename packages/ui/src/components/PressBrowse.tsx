// The press product browser: a Dali customer's press products as cards with previews the server renders (the
// latest forecast, or a chosen time), requested as the cards come into view. A card opens in the Press view or
// is cloned as a demo copy.

import { useEffect, useMemo, useRef, useState } from "react";
import type { PressProductsDto, PreviewErrorDto, TreeDto } from "@smartmet-layer-editor/server/dto";
import { api, getBlob } from "../api";
import { formatRoute } from "../route";
import { useHelpTopic } from "../help/Help";

type Product = PressProductsDto["products"][number];
type Thumb = { url: string } | { error: string } | "loading";

const ALL = "*";

/** The text of a failed thumbnail answer. */
function thumbError(status: number, body: unknown): string {
  const b = body as { error?: string; text?: PreviewErrorDto["text"] } | undefined;
  if (b?.error === "no-server") return "No SmartMet Server for the previews.";
  if (typeof b?.text === "string" && b.text !== "") return b.text;
  if (typeof b?.error === "string") return b.error;
  return `The preview could not be rendered (${status})`;
}

/** A datetime-local value (UTC) as ISO 8601, "" when not set. */
const isoTime = (local: string): string => (/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(local) ? `${local}:00Z` : "");

export function PressBrowse({ tree, customer: preset }: { tree?: TreeDto; customer?: string }) {
  useHelpTopic("press-browse");
  const dali = tree?.roots.find((r) => r.root === "dali");
  const customers = useMemo(() => (dali?.customers ?? []).map((c) => c.name).sort(), [dali]);
  const [customer, setCustomer] = useState(preset ?? "");
  useEffect(() => { if (customer === "" && customers.length > 0) setCustomer(preset && customers.includes(preset) ? preset : customers.includes("press") ? "press" : customers[0]!); }, [customers, customer, preset]);

  const [products, setProducts] = useState<Product[] | string>();
  useEffect(() => {
    if (customer === "") return;
    setProducts(undefined);
    api<PressProductsDto>("/api/press/products", { customer }).then((d) => setProducts(d.products), (e: unknown) => setProducts(e instanceof Error ? e.message : String(e)));
  }, [customer]);

  const [folder, setFolder] = useState(ALL);
  const [filter, setFilter] = useState("");
  const [time, setTime] = useState("");
  const [round, setRound] = useState(0);
  const [selected, setSelected] = useState<string>();
  const [thumbs, setThumbs] = useState<Record<string, Thumb>>({});
  const urls = useRef<string[]>([]);
  useEffect(() => () => { for (const u of urls.current) URL.revokeObjectURL(u); }, []);

  const list = typeof products === "object" ? products : [];
  const folders = useMemo(() => [...new Set(list.map((p) => p.folder))].sort(), [list]);
  const f = filter.trim().toLowerCase();
  const shown = list.filter((p) => (folder === ALL || p.folder === folder) && (!f || `${p.name} ${p.title ?? ""}`.toLowerCase().includes(f)));
  const iso = isoTime(time);

  /** Fetches the thumbnail of a product for the current time; `refresh` renders it again. */
  const load = (file: string, refresh: boolean) => {
    setThumbs((t) => ({ ...t, [file]: "loading" }));
    getBlob("/api/press/thumbnail", { product: file, ...(iso ? { time: iso } : {}), ...(refresh ? { refresh: "1" } : {}) }).then((r) => {
      if (r.ok) {
        const url = URL.createObjectURL(r.value);
        urls.current.push(url);
        setThumbs((t) => ({ ...t, [file]: { url } }));
      } else setThumbs((t) => ({ ...t, [file]: { error: thumbError(r.status, r.body) } }));
    }, (e: unknown) => setThumbs((t) => ({ ...t, [file]: { error: e instanceof Error ? e.message : String(e) } })));
  };

  const chosen = list.find((p) => p.file === selected);
  const chosenThumb = chosen ? thumbs[chosen.file] : undefined;
  return (
    <div className="press-browse">
      <h2>Press products</h2>
      <div className="press-browse-bar">
        <label>Customer <select value={customer} onChange={(e) => { setCustomer(e.target.value); setSelected(undefined); }}>
          {customers.map((c) => <option key={c} value={c}>{c}</option>)}
        </select></label>
        <label>Folder <select value={folder} onChange={(e) => setFolder(e.target.value)}>
          <option value={ALL}>all</option>
          {folders.map((x) => <option key={x} value={x}>{x === "" ? "(top)" : x}</option>)}
        </select></label>
        <label>Filter <input value={filter} placeholder="name or title" onChange={(e) => setFilter(e.target.value)} /></label>
        <label>Time (UTC) <input aria-label="Time" type="datetime-local" value={time} onChange={(e) => setTime(e.target.value)} /></label>
        {time !== "" && <button className="link" onClick={() => setTime("")}>now</button>}
        <button onClick={() => setRound((n) => n + 1)} title="Render the previews in view again (after a change in a shared file)">Render again</button>
      </div>
      <p className="note">Previews are rendered by the SmartMet server with {iso ? `the data of ${iso}` : "the latest forecast"}, a few at a time; they are kept until the product or the hour changes.</p>
      {typeof products === "string" && <p className="error" role="alert">{products}</p>}
      {products === undefined && customer !== "" && <p className="note">Loading the products of {customer}…</p>}
      {typeof products === "object" && shown.length === 0 && <p className="note">No press products{folder !== ALL || f ? " match" : ""}.</p>}
      <div className="press-browse-main">
        <div className="press-browse-grid">
          {shown.map((p) => (
            <Card key={p.file} product={p} thumb={thumbs[p.file]} time={iso} round={round} selected={p.file === selected}
              onLoad={load} onSelect={() => setSelected(p.file)} />
          ))}
        </div>
        {chosen && (
          <aside className="press-browse-panel" aria-label="Selected product">
            <h3>{chosen.title ?? chosen.name}</h3>
            <p className="note">{chosen.file}</p>
            {chosenThumb && typeof chosenThumb === "object" && "url" in chosenThumb && <img src={chosenThumb.url} alt={`Preview of ${chosen.name}`} />}
            <p>
              <button onClick={() => { window.location.hash = formatRoute({ view: "product", file: chosen.file, mode: "press" }); }}>Open</button>
            </p>
          </aside>
        )}
      </div>
    </div>
  );
}

/** A product card: fetches its thumbnail once it is in view, again when the time or the round changes. */
function Card({ product, thumb, time, round, selected, onLoad, onSelect }: {
  product: Product; thumb: Thumb | undefined; time: string; round: number; selected: boolean;
  onLoad: (file: string, refresh: boolean) => void; onSelect: () => void;
}) {
  const el = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const node = el.current;
    if (!node || typeof IntersectionObserver === "undefined") { setVisible(true); return; }
    const o = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) setVisible(true); }, { rootMargin: "200px" });
    o.observe(node);
    return () => o.disconnect();
  }, []);
  const loaded = useRef<{ time: string; round: number }>(undefined);
  useEffect(() => {
    if (!visible) return;
    const last = loaded.current;
    if (last && last.time === time && last.round === round) return;
    loaded.current = { time, round };
    onLoad(product.file, last !== undefined && last.round !== round);
  }, [visible, time, round]); // eslint-disable-line react-hooks/exhaustive-deps
  const page = product.page ? `${product.page.width} × ${product.page.height} ${product.page.unit}` : undefined;
  return (
    <button ref={el} className={`press-browse-card${selected ? " selected" : ""}`} aria-label={`card ${product.name}`} aria-pressed={selected} onClick={onSelect}>
      <span className="press-browse-thumb">
        {thumb === undefined || thumb === "loading" ? <span className="note">{thumb === "loading" ? "rendering…" : ""}</span>
          : "url" in thumb ? <img src={thumb.url} alt="" /> : <span className="error">{thumb.error}</span>}
      </span>
      <b>{product.name}</b>
      {product.title && <span className="note">{product.title}</span>}
      {page && <span className="note">{page}</span>}
    </button>
  );
}
