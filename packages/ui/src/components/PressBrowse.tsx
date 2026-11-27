// The press product browser: a Dali customer's press products as cards with previews the server renders (the
// latest forecast, or a chosen time), requested as the cards come into view. A card opens in the Press view or
// is cloned as a demo copy.

import { useEffect, useMemo, useRef, useState } from "react";
import { demoCopyEdits, parseJsonDoc, productNameProblem } from "@smartmet-layer-editor/core";
import type { FileDto, PressProductsDto, PreviewErrorDto, TreeDto } from "@smartmet-layer-editor/server/dto";
import { api, getBlob } from "../api";
import { saveBatch } from "../edit/session";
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

/** Thumbnail requests in flight at a time: the browser has few connections per server, the rest of the editor needs some. */
const MAX_REQUESTS = 3;

/**
 * Thumbnail requests, at most `max` in flight, the others queued in order. A newer request for the same product
 * replaces the older one: a queued one is dropped, a running one aborted, its answer never delivered.
 */
export class ThumbnailLoader {
  private running = 0;
  private readonly queue: { key: string; start: () => void }[] = [];
  private readonly current = new Map<string, AbortController>();
  constructor(private readonly max: number) {}

  request<T>(key: string, fetchIt: (signal: AbortSignal) => Promise<T>, done: (value: T) => void, failed: (e: unknown) => void): void {
    this.current.get(key)?.abort();
    const i = this.queue.findIndex((q) => q.key === key);
    if (i >= 0) this.queue.splice(i, 1);
    const ctl = new AbortController();
    this.current.set(key, ctl);
    const start = () => {
      this.running++;
      fetchIt(ctl.signal).then((v) => { if (!ctl.signal.aborted) done(v); }, (e: unknown) => { if (!ctl.signal.aborted) failed(e); })
        .finally(() => {
          if (this.current.get(key) === ctl) this.current.delete(key);
          this.running--;
          this.queue.shift()?.start();
        });
    };
    if (this.running < this.max) start(); else this.queue.push({ key, start });
  }

  cancelAll(): void {
    this.queue.length = 0;
    for (const c of this.current.values()) c.abort();
    this.current.clear();
  }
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
  const [cloning, setCloning] = useState<Product>();
  // the folders that exist below products/: a copy goes into one of them (the write path makes no directories)
  const treeProducts = dali?.customers.find((c) => c.name === customer)?.products ?? [];
  const existingFolders = useMemo(() => ["", ...new Set(treeProducts.map((p) => p.name).filter((n) => n.includes("/")).map((n) => n.slice(0, n.lastIndexOf("/"))))].sort(), [treeProducts]);
  // the shown image of each product (released when replaced or when the page goes) and the pending requests
  const urlOf = useRef<Record<string, string>>({});
  const loader = useRef(new ThumbnailLoader(MAX_REQUESTS));
  useEffect(() => () => {
    loader.current.cancelAll();
    for (const u of Object.values(urlOf.current)) URL.revokeObjectURL(u);
  }, []);
  // "now": the latest forecast changes on the hour; fetch the previews in view again then (not rendering again)
  const [hour, setHour] = useState(0);
  useEffect(() => {
    if (time !== "") return;
    const ms = 3_600_000 - (Date.now() % 3_600_000) + 1000;
    const timer = setTimeout(() => setHour((h) => h + 1), ms);
    return () => clearTimeout(timer);
  }, [time, hour]);

  const list = typeof products === "object" ? products : [];
  const folders = useMemo(() => [...new Set(list.map((p) => p.folder))].sort(), [list]);
  const f = filter.trim().toLowerCase();
  const shown = list.filter((p) => (folder === ALL || p.folder === folder) && (!f || `${p.name} ${p.title ?? ""}`.toLowerCase().includes(f)));
  const iso = isoTime(time);

  /** Fetches the thumbnail of a product for the current time; `refresh` renders it again. A newer request for the
   * product cancels an older one, so a late answer never replaces a newer preview. */
  const load = (file: string, refresh: boolean) => {
    setThumbs((t) => ({ ...t, [file]: "loading" }));
    const params = { product: file, ...(iso ? { time: iso } : {}), ...(refresh ? { refresh: "1" } : {}) };
    loader.current.request(file, (signal) => getBlob("/api/press/thumbnail", params, signal), (r) => {
      if (r.ok) {
        const url = URL.createObjectURL(r.value);
        const old = urlOf.current[file];
        urlOf.current[file] = url;
        if (old !== undefined) URL.revokeObjectURL(old);
        setThumbs((t) => ({ ...t, [file]: { url } }));
      } else setThumbs((t) => ({ ...t, [file]: { error: thumbError(r.status, r.body) } }));
    }, (e) => setThumbs((t) => ({ ...t, [file]: { error: e instanceof Error ? e.message : String(e) } })));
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
            <Card key={p.file} product={p} thumb={thumbs[p.file]} time={iso} round={round} hour={hour} selected={p.file === selected}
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
              {" "}<button onClick={() => setCloning(chosen)} title="A demo copy of this product in the same customer, with its own title">Clone…</button>
            </p>
          </aside>
        )}
      </div>
      {cloning && <CloneDialog source={cloning} customer={customer} folders={existingFolders} existing={new Set(treeProducts.map((p) => p.file))} onCancel={() => setCloning(undefined)} />}
    </div>
  );
}

/**
 * Clone…: a demo copy of the product in the same customer (sharing its partials, artwork and superblocks): the
 * source text with its own title (a copy of a template points at its source in template.from), created by the write path (never overwrites), opened in
 * the Press view. The folder defaults to demos/ where the customer has one.
 */
function CloneDialog({ source, customer, folders, existing, onCancel }: {
  source: Product; customer: string; folders: string[]; existing: Set<string>; onCancel: () => void;
}) {
  const base = source.name.slice(source.name.lastIndexOf("/") + 1);
  const [folder, setFolder] = useState(folders.includes("demos") ? "demos" : "");
  const [name, setName] = useState(`demo_${base}`);
  // the converter's note ("(converted from x.pre by qdpress -J)") is no part of a paper's title
  const [title, setTitle] = useState(`${(source.title ?? base).replace(/\s*\(converted from [^)]*\)\s*$/, "") || base} (demo)`);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const rel = `${folder === "" ? "" : `${folder}/`}${name}`;
  const file = `dali/customers/${customer}/products/${rel}.json`;
  const nameProblem = productNameProblem(name) ?? (existing.has(file) ? "A product of this name exists" : undefined);
  const titleProblem = title.trim() === "" ? "Enter a title" : undefined;
  const create = async () => {
    setTried(true);
    setError(undefined);
    if (nameProblem || titleProblem) return;
    setBusy(true);
    try {
      const src = await api<FileDto>("/api/file", { file: source.file });
      if (src.text === undefined) { setError("The product cannot be read as text"); return; }
      const value = parseJsonDoc(src.text).value;
      if (value === undefined) { setError("The product is not valid JSON"); return; }
      const out = await saveBatch({ edits: [{ file, baseHash: "", create: src.text, json: demoCopyEdits(value, title.trim(), source.file) }], label: `Clone ${source.name} as ${rel}` });
      if (out.kind !== "saved") { setError(out.kind === "conflict" ? "A file of this name appeared meanwhile" : out.kind === "refused" ? out.reason : out.message); return; }
      window.location.hash = formatRoute({ view: "product", file, mode: "press" });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  };
  const show = (p: string | undefined) => (tried && p ? <span className="error" role="alert"> {p}</span> : null);
  return (
    <div className="dialog-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="clone-title">
        <h3 id="clone-title">Clone {source.name}</h3>
        <p className="note">A demo copy in {customer}: it shares the original's partials, artwork and superblocks, and gets its own title.</p>
        <form onSubmit={(e) => { e.preventDefault(); void create(); }}>
          <p><label>Folder <select aria-label="Clone folder" value={folder} onChange={(e) => setFolder(e.target.value)}>
            {folders.map((x) => <option key={x} value={x}>products/{x}</option>)}
          </select></label></p>
          <p><label>File name <input aria-label="Clone file name" value={name} onChange={(e) => setName(e.target.value)} autoFocus /></label>.json{show(nameProblem)}</p>
          <p><label>Title <input aria-label="Clone title" value={title} size={40} onChange={(e) => setTitle(e.target.value)} /></label>{show(titleProblem)}</p>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="dialog-buttons">
            <button type="button" onClick={onCancel}>Cancel</button>
            <button type="submit" disabled={busy}>Create copy</button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** A product card: fetches its thumbnail once it is in view, again when the time or the round changes. */
function Card({ product, thumb, time, round, hour, selected, onLoad, onSelect }: {
  product: Product; thumb: Thumb | undefined; time: string; round: number; hour: number; selected: boolean;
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
  const loaded = useRef<{ time: string; round: number; hour: number }>(undefined);
  useEffect(() => {
    if (!visible) return;
    const last = loaded.current;
    if (last && last.time === time && last.round === round && last.hour === hour) return;
    loaded.current = { time, round, hour };
    onLoad(product.file, last !== undefined && last.round !== round);
  }, [visible, time, round, hour]); // eslint-disable-line react-hooks/exhaustive-deps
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
