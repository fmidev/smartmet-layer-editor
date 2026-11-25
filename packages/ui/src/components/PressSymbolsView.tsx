// Maintenance view: the symbol sets of a customer (directories under symbols/) with previews and where each symbol
// is used, and swapping a product from one set to another (names the new set lacks are reported, not changed).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseJsonDoc, swapSetEdits, symbolRefs, symbolSet, type JsonValue } from "@smartmet-layer-editor/core";
import type { FileDto, PressSymbolsDto } from "@smartmet-layer-editor/server/dto";
import { api } from "../api";
import { saveBatch } from "../edit/session";
import { sanitizeSvg } from "../press/select";
import { formatRoute } from "../route";

/** Whether a symbol reference names a file of a set ("" = directly under symbols/). */
const exists = (dto: PressSymbolsDto, u: string) => dto.sets.some((s) => symbolSet(u) === s.set && s.names.includes(s.set === "" ? u : u.slice(s.set.length + 1)));
const short = (file: string) => file.replace(/^dali\/customers\/[^/]+\/products\//, "");

export function PressSymbolsView({ customer }: { customer: string }) {
  const [dto, setDto] = useState<PressSymbolsDto>();
  const [problem, setProblem] = useState<string>();
  const [open, setOpen] = useState<string>();
  const load = useCallback(() => {
    api<PressSymbolsDto>("/api/press/symbols", { customer }).then((d) => { setDto(d); setProblem(undefined); },
      (e: unknown) => setProblem(e instanceof Error ? e.message : String(e)));
  }, [customer]);
  useEffect(load, [load]);
  if (problem) return <p className="error" role="alert">{problem}</p>;
  if (!dto) return <p className="note">Reading the symbols of {customer}…</p>;
  const usedIn = (set: string) => new Set(Object.entries(dto.uses).filter(([s]) => symbolSet(s) === set).flatMap(([, f]) => f)).size;
  return (
    <div className="press-symbols-view">
      <header className="phead"><h2>Symbol sets of {customer}</h2><span className="note">{dto.sets.length} sets</span></header>
      <SwapSet dto={dto} onDone={load} />
      <table className="press-symbol-sets">
        <thead><tr><th>Set</th><th>Symbols</th><th>Used by</th></tr></thead>
        <tbody>
          {dto.sets.map((s) => (
            <tr key={s.set}>
              <td><button className="link" aria-expanded={open === s.set} onClick={() => setOpen(open === s.set ? undefined : s.set)}>{s.set || "(directly under symbols/)"}</button>
                {open === s.set && <SymbolGrid customer={customer} set={s.set} names={s.names} uses={dto.uses} />}</td>
              <td>{s.names.length}</td>
              <td>{usedIn(s.set)} product{usedIn(s.set) === 1 ? "" : "s"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {Object.keys(dto.uses).some((u) => !exists(dto, u)) && (
        <section aria-label="Missing symbols">
          <h3>Symbols the products refer to that are not in any set</h3>
          <p className="note">A missing file draws nothing. Names without a set (such as a legend's <code>rect</code>) may be shapes the server draws itself.</p>
          <ul>{Object.entries(dto.uses).filter(([u]) => !exists(dto, u)).map(([u, files]) => (
            <li key={u}><code>{u}</code> <span className="note">in {files.map(short).join(", ")}</span></li>
          ))}</ul>
        </section>
      )}
    </div>
  );
}

function SymbolGrid({ customer, set, names, uses }: { customer: string; set: string; names: string[]; uses: Record<string, string[]> }) {
  return (
    <ul className="press-symbol-grid">
      {names.map((n) => {
        const u = uses[`${set}/${n}`] ?? [];
        return (
          <li key={n} title={u.length ? `Used by ${u.map(short).join(", ")}` : "Not used"}>
            <SymbolPreview customer={customer} name={`${set}/${n}`} />
            <span>{n}</span>
            <span className="note">{u.length ? `${u.length}×` : "unused"}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** One symbol drawn by a <use> of it, scaled to its bounding box. */
export function SymbolPreview({ customer, name }: { customer: string; name: string }) {
  const host = useRef<HTMLSpanElement>(null);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    let live = true;
    api<{ text: string }>("/api/press/symbol", { customer, name }).then(({ text }) => {
      if (!live || !host.current) return;
      const id = /<symbol[^>]*\sid="([^"]+)"/.exec(text)?.[1];
      const svg = sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="48" height="48">${text.replace(/<\?xml[^>]*>/, "")}${id ? `<use href="#${id}"/>` : ""}</svg>`);
      if (typeof svg === "string") { setBad(true); return; }
      host.current.replaceChildren(document.importNode(svg, true));
      const shown = host.current.querySelector("svg")!;
      const use = shown.querySelector("use") as SVGGraphicsElement | null;
      try { const b = use?.getBBox?.(); if (b && b.width > 0 && b.height > 0) shown.setAttribute("viewBox", `${b.x} ${b.y} ${b.width} ${b.height}`); } catch { /* not laid out */ }
    }, () => { if (live) setBad(true); });
    return () => { live = false; };
  }, [customer, name]);
  return <span ref={host} className="press-symbol-preview" aria-label={`Symbol ${name}`}>{bad ? "?" : null}</span>;
}

/** Points a product's symbols of one set to the same names in another set. */
function SwapSet({ dto, onDone }: { dto: PressSymbolsDto; onDone: () => void }) {
  const users = useMemo(() => [...new Set(Object.values(dto.uses).flat())].sort(), [dto]);
  const [file, setFile] = useState("");
  const [product, setProduct] = useState<{ value: JsonValue; hash: string }>();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [message, setMessage] = useState<{ kind: "error" | "note"; text: string }>();
  useEffect(() => {
    setProduct(undefined); setFrom(""); setMessage(undefined);
    if (!file) return;
    api<FileDto>("/api/file", { file }).then((d) => { if (d.text !== undefined && d.hash) setProduct({ value: parseJsonDoc(d.text).value ?? null, hash: d.hash }); },
      (e: unknown) => setMessage({ kind: "error", text: e instanceof Error ? e.message : String(e) }));
  }, [file]);
  const fromSets = product ? [...new Set(symbolRefs(product.value).map((r) => symbolSet(r.symbol)))].sort() : [];
  const available = useMemo(() => new Set(dto.sets.flatMap((s) => s.names.map((n) => `${s.set}/${n}`))), [dto]);
  const plan = product && from && to && from !== to ? swapSetEdits(product.value, from, to, available) : undefined;
  const apply = async () => {
    if (!plan || !product) return;
    const out = await saveBatch({ edits: [{ file, baseHash: product.hash, json: plan.edits }], label: `Symbols of ${short(file)}: ${from} → ${to}` });
    setMessage(out.kind === "saved" ? { kind: "note", text: `${plan.swapped} symbol references now use ${to}.` } : { kind: "error", text: out.kind === "refused" ? out.reason : out.kind === "conflict" ? "The product changed meanwhile." : out.message });
    setFile(""); onDone();
  };
  return (
    <section className="press-swap" aria-label="Swap a symbol set">
      <h3>Use another symbol set in a product</h3>
      <p className="press-add">
        <select aria-label="Product" value={file} onChange={(e) => setFile(e.target.value)}>
          <option value="">Product…</option>{users.map((f) => <option key={f} value={f}>{short(f)}</option>)}
        </select>
        <select aria-label="From set" value={from} disabled={!product} onChange={(e) => setFrom(e.target.value)}>
          <option value="">From set…</option>{fromSets.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <select aria-label="To set" value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">To set…</option>{dto.sets.map((s) => <option key={s.set} value={s.set}>{s.set}</option>)}
        </select>
        <button disabled={!plan || plan.swapped === 0} onClick={() => { void apply(); }}>Swap</button>
      </p>
      {plan && <p className={plan.missing.length ? "warn" : "note"}>{plan.swapped} references change.{plan.missing.length ? ` ${to} has no ${plan.missing.join(", ")}; those stay in ${from}.` : ""}</p>}
      {message && <p className={message.kind === "error" ? "error" : "note"} role={message.kind === "error" ? "alert" : "status"}>{message.text}</p>}
      {file && <p><a href={formatRoute({ view: "product", file, mode: "press" })}>Open {short(file)}</a></p>}
    </section>
  );
}
