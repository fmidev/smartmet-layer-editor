// A new press product of a Dali customer: a copy of one of the customer's templates (a press product with a
// `template` block; the copy opens in the customiser) or a blank page of a given size (opens in the Press view).
// The file is created by the server's write path, which never overwrites an existing file.

import { useEffect, useMemo, useState } from "react";
import { fromTemplateEdits, newPressProductText, PAGE_SIZES, pageProblem, productNameProblem, type JsonEdit } from "@smartmet-layer-editor/core";
import type { FileDto, PressTemplatesDto, TreeDto } from "@smartmet-layer-editor/server/dto";
import { api } from "../api";
import { saveBatch } from "../edit/session";
import { formatRoute } from "../route";
import { useHelpTopic } from "../help/Help";

type Start = { kind: "template"; file: string } | { kind: "blank" };

export function PressNewProduct({ tree, customer: preset }: { tree?: TreeDto; customer?: string }) {
  useHelpTopic("press-new");
  const dali = tree?.roots.find((r) => r.root === "dali");
  const customers = useMemo(() => (dali?.customers ?? []).map((c) => c.name).sort(), [dali]);
  const [customer, setCustomer] = useState(preset ?? "");
  useEffect(() => { if (customer === "" && customers.length > 0) setCustomer(preset && customers.includes(preset) ? preset : customers.includes("press") ? "press" : customers[0]!); }, [customers, customer, preset]);
  const products = dali?.customers.find((c) => c.name === customer)?.products ?? [];
  // the folders below products/ that hold products: a new file goes into an existing directory
  const folders = useMemo(() => ["", ...new Set(products.map((p) => p.name).filter((n) => n.includes("/")).map((n) => n.slice(0, n.lastIndexOf("/"))))].sort(), [products]);

  const [templates, setTemplates] = useState<PressTemplatesDto["templates"]>();
  const [start, setStart] = useState<Start>({ kind: "blank" });
  useEffect(() => {
    if (customer === "") return;
    setTemplates(undefined);
    api<PressTemplatesDto>("/api/press/templates", { customer }).then((d) => {
      setTemplates(d.templates);
      setStart(d.templates.length > 0 ? { kind: "template", file: d.templates[0]!.file } : { kind: "blank" });
    }, () => { setTemplates([]); setStart({ kind: "blank" }); });
  }, [customer]);

  const [folder, setFolder] = useState("");
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [language, setLanguage] = useState("fi");
  const [size, setSize] = useState("A4");
  const [width, setWidth] = useState("210");
  const [height, setHeight] = useState("297");
  const [bleed, setBleed] = useState("3");
  const [crop, setCrop] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [tried, setTried] = useState(false);

  const pickSize = (s: string) => {
    setSize(s);
    const p = PAGE_SIZES[s];
    if (p) { setWidth(String(p[0])); setHeight(String(p[1])); }
  };
  const file = `dali/customers/${customer}/products/${folder === "" ? "" : `${folder}/`}${name}.json`;
  const nameProblem = productNameProblem(name) ?? (products.some((p) => p.file === file) ? "A product of this name exists" : undefined);
  const page = { width: Number(width), height: Number(height), bleed: bleed.trim() === "" ? undefined : Number(bleed) };
  const sizeProblem = start.kind === "blank" ? pageProblem(page) : undefined;
  const titleProblem = title.trim() === "" ? "Enter a title" : undefined;

  const create = async () => {
    setTried(true);
    setError(undefined);
    if (customer === "" || nameProblem || sizeProblem || titleProblem) return;
    setBusy(true);
    try {
      let text: string, json: JsonEdit[] = [];
      if (start.kind === "template") {
        const t = await api<FileDto>("/api/file", { file: start.file });
        if (t.text === undefined) { setError("The template cannot be read as text"); return; }
        text = t.text;
        json = fromTemplateEdits(title.trim(), start.file);
      } else {
        text = newPressProductText({ title: title.trim(), language, width: page.width, height: page.height, unit: "mm", ...(page.bleed !== undefined ? { bleed: page.bleed } : {}), cropMarks: crop });
      }
      const out = await saveBatch({ edits: [{ file, baseHash: "", create: text, json }], label: `New press product ${name}` });
      if (out.kind !== "saved") { setError(out.kind === "conflict" ? "A file of this name appeared meanwhile" : out.kind === "refused" ? out.reason : out.message); return; }
      window.location.hash = formatRoute({ view: "product", file, mode: start.kind === "template" ? "customise" : "press" });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  };

  const show = (p: string | undefined) => (tried && p ? <span className="error" role="alert"> {p}</span> : null);
  if (!tree) return <p className="note">Loading…</p>;
  if (customers.length === 0) return <p className="note">The checkout has no Dali customers.</p>;
  return (
    <section className="press-new" aria-label="New press product">
      <h2>New press product</h2>
      <form onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <fieldset>
          <legend>Where</legend>
          <label>Customer <select aria-label="Customer" value={customer} onChange={(e) => { setCustomer(e.target.value); setFolder(""); }}>
            {customers.map((c) => <option key={c} value={c}>{c}</option>)}
          </select></label>
          <label>Folder <select aria-label="Folder" value={folder} onChange={(e) => setFolder(e.target.value)}>
            {folders.map((f) => <option key={f} value={f}>products/{f}</option>)}
          </select></label>
          <label>File name <input aria-label="File name" value={name} placeholder="weather_page" aria-invalid={tried && !!nameProblem} onChange={(e) => setName(e.target.value.trim())} />.json</label>
          {show(nameProblem)}
        </fieldset>
        <fieldset>
          <legend>Start from</legend>
          <p className="note">To start from an existing product, <a href={formatRoute({ view: "press-browse", ...(customer !== "" ? { customer } : {}) })}>browse the press products</a> and clone one.</p>
          {templates === undefined ? <p className="note">Looking for templates…</p> : (
            <ul className="press-new-starts">
              {templates.map((t) => (
                <li key={t.file}><label>
                  <input type="radio" name="start" checked={start.kind === "template" && start.file === t.file} onChange={() => setStart({ kind: "template", file: t.file })} />
                  <b>{t.title ?? t.name}</b> <span className="note">template {t.name}, {t.fieldCount} field{t.fieldCount === 1 ? "" : "s"}</span>
                  {t.description && <span className="note press-new-desc">{t.description}</span>}
                </label></li>
              ))}
              <li><label>
                <input type="radio" name="start" checked={start.kind === "blank"} onChange={() => setStart({ kind: "blank" })} />
                <b>Blank page</b> <span className="note">a white page of the size below; add layers in the Press view</span>
              </label></li>
            </ul>
          )}
          {templates?.length === 0 && <p className="note">{customer} has no templates yet. A press product becomes a template when it has a title or fields in the template customiser (☆ in the Press view).</p>}
        </fieldset>
        <fieldset>
          <legend>Product</legend>
          <label>Title <input aria-label="Title" value={title} placeholder="Weather of the day" aria-invalid={tried && !!titleProblem} onChange={(e) => setTitle(e.target.value)} /></label>
          {show(titleProblem)}
          {start.kind === "blank" && <>
            <label>Language <select aria-label="Language" value={language} onChange={(e) => setLanguage(e.target.value)}>
              {["fi", "sv", "en"].map((l) => <option key={l} value={l}>{l}</option>)}
            </select></label>
            <label>Page <select aria-label="Page" value={size} onChange={(e) => pickSize(e.target.value)}>
              {[...Object.keys(PAGE_SIZES), "Custom"].map((s) => <option key={s} value={s}>{s}</option>)}
            </select></label>
            <label>Width <input aria-label="Width (mm)" size={5} inputMode="decimal" value={width} onChange={(e) => { setWidth(e.target.value); setSize("Custom"); }} /> mm</label>
            <label>Height <input aria-label="Height (mm)" size={5} inputMode="decimal" value={height} onChange={(e) => { setHeight(e.target.value); setSize("Custom"); }} /> mm</label>
            <label>Bleed <input aria-label="Bleed (mm)" size={3} inputMode="decimal" value={bleed} onChange={(e) => setBleed(e.target.value)} /> mm</label>
            <label><input type="checkbox" checked={crop} onChange={(e) => setCrop(e.target.checked)} /> Crop marks</label>
            {show(sizeProblem)}
          </>}
        </fieldset>
        <p>
          <button type="submit" disabled={busy || customer === ""}>{busy ? "Creating…" : "Create"}</button>
          <span className="note"> {file}</span>
        </p>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    </section>
  );
}
