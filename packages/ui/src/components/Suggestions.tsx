// The §8.2 suggestions for one product, as dismissible notes. They are never applied automatically:
// "Preview…" opens the refactoring dialog. A dismissal lasts for the browser session.
// Opening a product only peeks at the latest analysis (never starts one); after a change the notes are
// marked out of date and "Check for suggestions" asks for a new analysis.
import { useEffect, useRef, useState } from "react";
import type { SuggestionDto, SuggestionsDto } from "@smartmet-layer-editor/server/dto";
import { api, onServerEvent } from "../api";
import type { Change } from "./ProductView";
import { useRefactor } from "./RefactorDialog";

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
  const [changed, setChanged] = useState(false); // a change since the last answer
  const [dismissed, setDismissed] = useState<Set<string>>(readDismissed);
  const openRefactor = useRefactor();
  const seq = useRef(0);

  /** peek: the latest analysis as it is; otherwise asks for the current one (the server analyses). */
  const load = (peek: boolean) => {
    const n = ++seq.current;
    api<SuggestionsDto>("/api/suggestions", { product, ...(peek ? { peek: "1" } : {}) }).then((d) => {
      if (n !== seq.current) return;
      setDto(d && Array.isArray(d.suggestions) ? d : undefined);
      setChanged(false);
    }, () => { if (n === seq.current) setDto(undefined); }); // suggestions are optional: no error shown
  };
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => { setDto(undefined); setChanged(false); load(true); return () => { seq.current++; }; }, [product]); // eslint-disable-line react-hooks/exhaustive-deps
  const lastSeq = useRef(change.seq);
  useEffect(() => {
    if (change.seq === lastSeq.current) return;
    lastSeq.current = change.seq;
    setChanged(true);
  }, [change]);
  // A finished analysis (asked for here, by the duplication report or by anyone): peek again.
  useEffect(() => onServerEvent((e) => { if (e.type === "analysis" && e.what === "report") loadRef.current(true); }), []);

  const shown = (dto?.suggestions ?? []).filter((s) => !dismissed.has(keyOf(product, s)));
  const analysing = dto?.indexing === true;
  const outdated = changed || dto?.stale === true;
  const offerCheck = dto !== undefined && !analysing && (outdated || dto.unanalysed === true || dto.failed === true);
  if (shown.length === 0 && !offerCheck && !analysing) return null;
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
          {outdated && <span className="note"> (may be out of date)</span>}
          {openRefactor && dto?.refactorDisabled === undefined && <button onClick={() => openRefactor({ request: s.refactor })}>Preview…</button>}
          <button onClick={() => dismiss(s)}>Dismiss</button>
        </div>
      ))}
      {shown.length > 0 && dto?.refactorDisabled !== undefined && <p className="note refactor-disabled" role="status">{dto.refactorDisabled}</p>}
      {analysing ? <p className="note suggestions-check" role="status">Analysing the checkout for suggestions…</p>
        : offerCheck && (
          <p className="note suggestions-check">
            {dto.failed ? "The last analysis failed." : dto.unanalysed ? "The checkout has not been analysed for suggestions." : "Suggestions may be out of date."}{" "}
            <button onClick={() => load(false)}>Check for suggestions</button>
          </p>
        )}
    </div>
  );
}
