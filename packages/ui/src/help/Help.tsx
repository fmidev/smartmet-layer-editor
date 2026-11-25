// Context help: views say which help topic applies while they are shown (useHelpTopic); "?" (the key, outside text
// fields, or the status bar button) opens the most specific of them, with a menu of the others.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { HELP_TOPICS, topicById } from "./topics";

interface HelpApi {
  /** registers a topic as applying now; returns its removal */
  register: (id: string) => () => void;
  open: () => void;
}
const HelpContext = createContext<HelpApi | undefined>(undefined);

/** Typing targets where "?" is a character, not a request for help. */
export function isTyping(t: EventTarget | null): boolean {
  if (!(t instanceof Element)) return false;
  return t.closest("input, textarea, select, [contenteditable=''], [contenteditable='true'], .cm-editor") !== null;
}

export function HelpProvider({ children }: { children: ReactNode }) {
  // the topics that apply, in the order they were shown
  const [active, setActive] = useState<string[]>([]);
  const [shown, setShown] = useState<string>();
  const activeRef = useRef(active);
  activeRef.current = active;
  const seq = useRef(0);

  const register = useCallback((id: string) => {
    const key = `${id}#${++seq.current}`;
    setActive((a) => [...a, key]);
    return () => setActive((a) => a.filter((k) => k !== key));
  }, []);
  const open = useCallback(() => {
    let best: { id: string; level: number } | undefined;
    for (const k of activeRef.current) {
      const id = k.replace(/#\d+$/, ""), level = topicById(id)?.level ?? 0;
      if (!best || level >= best.level) best = { id, level };
    }
    setShown(best?.id ?? "general");
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "?" || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      e.preventDefault();
      open();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const api = useMemo(() => ({ register, open }), [register, open]);
  const here = new Set(active.map((k) => k.replace(/#\d+$/, "")));
  return (
    <HelpContext.Provider value={api}>
      {children}
      {shown !== undefined && <HelpDialog topic={shown} here={here} onTopic={setShown} onClose={() => setShown(undefined)} />}
    </HelpContext.Provider>
  );
}

/** The help topic of a view while it is shown (and `on`). */
export function useHelpTopic(id: string, on = true): void {
  const api = useContext(HelpContext);
  useEffect(() => (api && on ? api.register(id) : undefined), [api, id, on]);
}

/** The "?" button: help for what is shown now. */
export function HelpButton() {
  const api = useContext(HelpContext);
  if (!api) return null;
  return <button className="help-button" title="Help for this view (?)" aria-label="Help" onClick={api.open}>?</button>;
}

function HelpDialog({ topic, here, onTopic, onClose }: { topic: string; here: Set<string>; onTopic: (id: string) => void; onClose: () => void }) {
  const t = topicById(topic) ?? HELP_TOPICS[0]!;
  const box = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState(false);
  useEffect(() => { box.current?.focus(); }, [topic]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [onClose]);
  const categories = [...new Set(HELP_TOPICS.map((x) => x.category))];
  return (
    <div className="dialog-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} className="dialog help-dialog" role="dialog" aria-modal="true" aria-labelledby="help-title" tabIndex={-1}>
        <div className="help-head">
          <h3 id="help-title">{t.title}</h3>
          <button aria-expanded={menu} onClick={() => setMenu((m) => !m)}>Other topics</button>
          <button aria-label="Close help" onClick={onClose}>×</button>
        </div>
        {menu && (
          <nav className="help-menu" aria-label="Help topics">
            {categories.map((c) => (
              <div key={c}>
                <h4>{c}</h4>
                <ul>
                  {HELP_TOPICS.filter((x) => x.category === c).map((x) => (
                    <li key={x.id}>
                      <button className="link" aria-current={x.id === t.id ? "true" : undefined} onClick={() => { onTopic(x.id); setMenu(false); }}>{x.title}</button>
                      {here.has(x.id) && x.id !== t.id && <span className="note"> (in use)</span>}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        )}
        {t.intro && <p className="note">{t.intro}</p>}
        <table className="help-table">
          <tbody>{t.rows.map(([k, v]) => <tr key={k}><th scope="row">{k}</th><td>{v}</td></tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}
