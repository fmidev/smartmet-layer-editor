// The published page of a press product laid over the rendered one (server --references; references.ts there):
// a choice of the product's published pages, an opacity and a difference blend, remembered per product.

import { useEffect, useState } from "react";
import { getBlob, getJson } from "../api";

interface ReferenceDto { name: string; kind: "pdf" | "image"; modified: string }
interface ReferencesDto { configured: boolean; references: ReferenceDto[] }
interface Choice { name: string; opacity: number; difference: boolean }

const NONE: Choice = { name: "", opacity: 0.5, difference: false };
const storeKey = (file: string) => `slayer.press.reference:${file}`;

function readChoice(file: string): Choice {
  try {
    const v = JSON.parse(localStorage.getItem(storeKey(file)) ?? "null") as Partial<Choice> | null;
    if (!v || typeof v !== "object") return NONE;
    return {
      name: typeof v.name === "string" ? v.name : "",
      opacity: typeof v.opacity === "number" && v.opacity >= 0 && v.opacity <= 1 ? v.opacity : 0.5,
      difference: v.difference === true,
    };
  } catch { return NONE; }
}

export interface ReferenceCtl {
  list: ReferencesDto | undefined;
  choice: Choice;
  setChoice: (c: Choice) => void;
  url: string | undefined;
  problem: string | undefined;
}

/** The published pages of the product, the user's choice and the chosen page's image. */
export function useReference(file: string): ReferenceCtl {
  const [list, setList] = useState<ReferencesDto>();
  const [choice, setChoiceState] = useState<Choice>(() => readChoice(file));
  const [url, setUrl] = useState<string>();
  const [problem, setProblem] = useState<string>();
  useEffect(() => {
    setChoiceState(readChoice(file));
    let live = true;
    void getJson<ReferencesDto>("/api/press/references", { product: file }).then((r) => { if (live) setList(r.ok ? r.value : undefined); }, () => undefined);
    return () => { live = false; };
  }, [file]);
  const setChoice = (c: Choice) => {
    setChoiceState(c);
    try { localStorage.setItem(storeKey(file), JSON.stringify(c)); } catch { /* no storage */ }
  };
  // the image of the chosen page (a listed one only)
  const listed = list?.references.some((r) => r.name === choice.name) === true;
  useEffect(() => {
    setProblem(undefined);
    if (!listed) { setUrl(undefined); return; }
    let live = true, made: string | undefined;
    void getBlob("/api/press/reference", { product: file, name: choice.name }).then((r) => {
      if (!live) return;
      if (!r.ok) {
        const b = r.body as { error?: string } | undefined;
        setProblem(`The published page could not be shown: ${b?.error ?? r.status}`);
        setUrl(undefined);
        return;
      }
      made = URL.createObjectURL(r.value);
      setUrl(made);
    }, (e: unknown) => { if (live) setProblem(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [file, choice.name, listed]);
  return { list, choice, setChoice, url, problem };
}

/** The toolbar control: which published page, how opaque, and the difference blend. */
export function ReferenceControl({ ctl }: { ctl: ReferenceCtl }) {
  const { list, choice, setChoice, problem } = ctl;
  if (!list?.configured) return null;
  if (list.references.length === 0) return <span className="note press-reference-ctl">No published pages of this product</span>;
  return (
    <span className="press-reference-ctl" title="The page the newspaper printed, laid over the rendered page">
      <label>Reference <select aria-label="Reference" value={list.references.some((r) => r.name === choice.name) ? choice.name : ""}
        onChange={(e) => setChoice({ ...choice, name: e.target.value })}>
        <option value="">none</option>
        {list.references.map((r) => <option key={r.name} value={r.name}>{r.name}</option>)}
      </select></label>
      {choice.name !== "" && <>
        {!choice.difference && <input type="range" aria-label="Reference opacity" min={0.1} max={1} step={0.05} value={choice.opacity}
          onChange={(e) => setChoice({ ...choice, opacity: Number(e.target.value) })} />}
        <label title="Difference blend: what matches turns black, what differs shows in colour">
          <input type="checkbox" aria-label="Difference" checked={choice.difference} onChange={(e) => setChoice({ ...choice, difference: e.target.checked })} /> Difference
        </label>
      </>}
      {problem && <span className="error" role="alert"> {problem}</span>}
    </span>
  );
}

/** The chosen page over the rendered one, stretched to the page's size on screen; it never takes clicks. A difference
 * is drawn at full strength (what matches turns black only then). */
export function ReferenceImage({ ctl, size }: { ctl: ReferenceCtl; size: { width: number; height: number } | undefined }) {
  if (!ctl.url || !size) return null;
  return <img className="press-reference" src={ctl.url} alt=""
    style={{ left: 0, top: 0, width: size.width, height: size.height, opacity: ctl.choice.difference ? 1 : ctl.choice.opacity, mixBlendMode: ctl.choice.difference ? "difference" : "normal" }} />;
}
