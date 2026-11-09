// The §8.2 suggestions for one product, as dismissible notes. They are never applied automatically:
// "Preview…" opens the refactoring dialog. A dismissal lasts for the browser session.
import { useEffect, useRef, useState } from "react";
import type { SuggestionDto, SuggestionsDto } from "@smartmet-layer-editor/server/dto";
import { api, onServerEvent } from "../api";
import type { Change } from "./ProductView";
import { RefactorDialog } from "./RefactorDialog";

const DISMISSED_KEY = "smartmet-layer-editor.dismissed-suggestions";
let memoryDismissed: string[] = [];

function readDismissed(): Set<string> {
  try {
    const s = sessionStorage.getItem(DISMISSED_KEY);
    if (s === null) return new Set();
    const v: unknown = JSON.parse(s);
    if (Array.isArray(v)) return new Set(v.filter((x): x is string => typeof x === "string"));
  } catch { /* storage unavailable or malformed: memory only */ }
  return new Set(memoryDismissed);
}

function writeDismissed(d: Set<string>): void {
  memoryDismissed = [...d];
  try { sessionStorage.setItem(DISMISSED_KEY, JSON.stringify(memoryDismissed)); } catch { /* kept in memory */ }
}

/** A suggestion's identity: its product and the refactoring it offers. */
const keyOf = (product: string, s: SuggestionDto): string => `${product}\0${JSON.stringify(s.refactor)}`;

export function Suggestions({ product, change }: { product: string; change: Change }) {
  const [dto, setDto] = useState<SuggestionsDto>();
  const [dismissed, setDismissed] = useState<Set<string>>(readDismissed);
  const [open, setOpen] = useState<SuggestionDto>();
  const seq = useRef(0);

  const load = () => {
    const n = ++seq.current;
    api<SuggestionsDto>("/api/suggestions", { product }).then((d) => {
      if (n === seq.current) setDto(d && Array.isArray(d.suggestions) ? d : undefined);
    }, () => { if (n === seq.current) setDto(undefined); }); // suggestions are optional: no error shown
  };
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => { setDto(undefined); load(); return () => { seq.current++; }; }, [product]); // eslint-disable-line react-hooks/exhaustive-deps
  const lastSeq = useRef(change.seq);
  useEffect(() => {
    if (change.seq === lastSeq.current) return;
    lastSeq.current = change.seq;
    load();
  }, [change]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => onServerEvent((e) => { if (e.type === "analysis" && e.what === "report") loadRef.current(); }), []);

  const shown = (dto?.suggestions ?? []).filter((s) => !dismissed.has(keyOf(product, s)));
  if (shown.length === 0 && !open) return null;
  const dismiss = (s: SuggestionDto) => {
    const next = new Set(readDismissed());
    next.add(keyOf(product, s));
    writeDismissed(next);
    setDismissed(next);
  };

  return (
    <div className="suggestions">
      {shown.map((s) => (
        <div key={keyOf(product, s)} className="banner suggestion" role="note">
          <span>{s.message}</span>{" "}
          <span className="note saving">saves {s.savingLines} lines</span>
          {dto?.stale && <span className="note"> (may be out of date: the checkout is being analysed again)</span>}
          <button onClick={() => setOpen(s)}>Preview…</button>
          <button onClick={() => dismiss(s)}>Dismiss</button>
        </div>
      ))}
      {open && <RefactorDialog request={open.refactor} onClose={() => setOpen(undefined)} />}
    </div>
  );
}
