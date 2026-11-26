// Editor suggestions (WMS design docs/superpowers/specs/2026-11-26-editor-suggestions-design.md): rules (C)
// and analyses of the rendered page (A) run quietly after each change and only decide whether the
// Suggestions button shows; probe renders (B) run only from the panel. Nothing pops up and nothing is
// applied automatically: a suggestion's edit opens the preview dialog, and a dismissal lasts for the
// browser session.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ruleSuggestions, type EditorSuggestion, type JsonValue } from "@smartmet-layer-editor/core";
import { useHelpTopic } from "../help/Help";
import { usePressBlocks } from "./PressBlocks";
import { useRefactor } from "./RefactorDialog";

const DISMISSED_KEY = "smartmet-layer-editor.dismissed-editor-suggestions";
let memoryDismissed: string[] = [];

function readDismissed(): Set<string> {
  try {
    const s = sessionStorage.getItem(DISMISSED_KEY);
    if (s !== null) {
      const v: unknown = JSON.parse(s);
      if (Array.isArray(v)) return new Set(v.filter((x): x is string => typeof x === "string"));
    }
  } catch { /* storage unavailable or malformed: memory only */ }
  return new Set(memoryDismissed);
}
function writeDismissed(d: Set<string>): void {
  memoryDismissed = [...d];
  try { sessionStorage.setItem(DISMISSED_KEY, JSON.stringify(memoryDismissed)); } catch { /* kept in memory */ }
}

/** A panel action of its own (B: a probe render), shown at the top of the panel. */
export interface SuggestionTool { id: string; label: string; title?: string; run: () => Promise<void> | void; busy?: boolean }

export interface SuggestionsState {
  /** the suggestions not dismissed, in source order */
  shown: EditorSuggestion[];
  /** replaces the suggestions of one source (C rules, A layout, B probes) */
  report: (source: string, list: EditorSuggestion[]) => void;
  dismiss: (s: EditorSuggestion) => void;
  preview: (s: EditorSuggestion) => void;
  open: boolean;
  setOpen: (v: boolean) => void;
  tools: SuggestionTool[];
  setTools: (source: string, tools: SuggestionTool[]) => void;
}
const Ctx = createContext<SuggestionsState | undefined>(undefined);
export const useEditorSuggestions = (): SuggestionsState | undefined => useContext(Ctx);

const customerOf = (file: string): string | undefined => /^dali\/customers\/([^/]+)\//.exec(file)?.[1];

/** Runs `job` once things are quiet: after `ms` without a new call, in idle time when the browser has it. */
export function useQuiet(ms = 600) {
  const t = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => { if (t.current) clearTimeout(t.current); }, []);
  return useCallback((job: () => void) => {
    if (t.current) clearTimeout(t.current);
    t.current = setTimeout(() => {
      const ric = (window as unknown as { requestIdleCallback?: (f: () => void, o?: { timeout: number }) => number }).requestIdleCallback;
      if (ric) ric(job, { timeout: 2000 }); else job();
    }, ms);
  }, [ms]);
}

/**
 * The suggestions of the open product: `root` is the product file's JSON, `hash` its hash (the base of
 * the edits). The C rules run here after each change; other sources report through the context.
 */
export function SuggestionsProvider({ file, hash, root, children }: { file: string; hash: string | undefined; root: JsonValue | null | undefined; children: ReactNode }) {
  const [sources, setSources] = useState<Record<string, EditorSuggestion[]>>({});
  const [toolSources, setToolSources] = useState<Record<string, SuggestionTool[]>>({});
  const [dismissed, setDismissed] = useState<Set<string>>(readDismissed);
  const [open, setOpen] = useState(false);
  const openRefactor = useRefactor();
  const quiet = useQuiet();
  const blocks = usePressBlocks(customerOf(file));
  const areas = typeof blocks === "object" ? blocks.areas : undefined;

  const report = useCallback((source: string, list: EditorSuggestion[]) => setSources((s) => {
    const prev = s[source];
    if (prev && prev.length === list.length && prev.every((x, i) => x.id === list[i]!.id && x.title === list[i]!.title)) return s;
    return { ...s, [source]: list };
  }), []);
  const setTools = useCallback((source: string, tools: SuggestionTool[]) => setToolSources((s) => ({ ...s, [source]: tools })), []);

  // C: the rules, quietly after each change
  useEffect(() => {
    quiet(() => report("rules", ruleSuggestions(root ?? undefined, { ...(areas ? { areas } : {}) })));
  }, [root, areas, quiet, report]);
  useEffect(() => { setSources({}); setToolSources({}); setOpen(false); }, [file]);

  const key = (s: EditorSuggestion) => `${file}\0${s.id}`;
  const shown = useMemo(() => Object.values(sources).flat().filter((s) => !dismissed.has(key(s))), [sources, dismissed, file]); // eslint-disable-line react-hooks/exhaustive-deps
  const dismiss = useCallback((s: EditorSuggestion) => {
    const next = new Set(readDismissed());
    next.add(`${file}\0${s.id}`);
    writeDismissed(next);
    setDismissed(next);
  }, [file]);
  const preview = useCallback((s: EditorSuggestion) => {
    if (!openRefactor || !s.edits?.length || !hash) return;
    openRefactor({ edit: { edits: [{ file, baseHash: hash, json: s.edits }], label: s.editLabel ?? s.title }, title: s.title,
      note: `${s.basis}${s.detail ? `: ${s.detail}` : ""}` });
  }, [openRefactor, file, hash]);
  const tools = useMemo(() => Object.values(toolSources).flat(), [toolSources]);
  const value = useMemo<SuggestionsState>(() => ({ shown, report, dismiss, preview, open, setOpen, tools, setTools }), [shown, report, dismiss, preview, open, tools, setTools]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The button at the right end of the preview toolbar: its slot is always there; it shows only with suggestions. */
export function SuggestionsButton() {
  const s = useEditorSuggestions();
  const n = s?.shown.length ?? 0;
  return (
    <span className="suggest-slot">
      {s && (n > 0 || s.open) && (
        <button className="suggest-button" aria-expanded={s.open} aria-label={`Suggestions (${n})`} title="Suggestions for this product"
          onClick={() => s.setOpen(!s.open)}>Suggestions <span className="suggest-count">{n}</span></button>
      )}
    </span>
  );
}

/** The panel the button opens: the suggestions grouped by layer or block, each with its basis. */
export function SuggestionsPanel() {
  const s = useEditorSuggestions();
  useHelpTopic("suggestions", s?.open === true);
  if (!s?.open) return null;
  const groups = new Map<string, EditorSuggestion[]>();
  for (const x of s.shown) groups.set(x.group, [...(groups.get(x.group) ?? []), x]);
  return (
    <section className="suggest-panel" aria-label="Suggestions">
      <header>
        <strong>Suggestions</strong>
        <button className="icon" aria-label="Close suggestions" onClick={() => s.setOpen(false)}>×</button>
      </header>
      {s.tools.length > 0 && <div className="suggest-tools">{s.tools.map((t) => (
        <button key={t.id} disabled={t.busy} title={t.title} onClick={() => void t.run()}>{t.busy ? `${t.label} …` : t.label}</button>
      ))}</div>}
      {s.shown.length === 0 && <p className="note">No suggestions.</p>}
      {[...groups].map(([g, list]) => (
        <div key={g} className="suggest-group" role="group" aria-label={g}>
          <h4>{g}</h4>
          {list.map((x) => (
            <div key={x.id} className="suggest-item">
              <div><span className="suggest-basis" title={x.evidence}>{x.basis}</span>{x.approximate && <span className="suggest-basis" title="Measured with the browser's fonts, which may differ from the server's">approximate</span>} {x.title}</div>
              {x.detail && <p className="note">{x.detail}</p>}
              {x.evidence && <p className="note suggest-evidence">{x.evidence}</p>}
              <div className="suggest-actions">
                {x.edits && x.edits.length > 0 && <button onClick={() => s.preview(x)}>Preview…</button>}
                <button onClick={() => s.dismiss(x)}>Dismiss</button>
              </div>
            </div>
          ))}
        </div>
      ))}
    </section>
  );
}
