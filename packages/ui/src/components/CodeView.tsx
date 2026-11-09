import { autocompletion } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { json } from "@codemirror/lang-json";
import { Annotation, Compartment, EditorState, RangeSet, StateEffect, StateField, type Extension } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, gutter, hoverTooltip, keymap, lineNumbers, type DecorationSet } from "@codemirror/view";
import { useEffect, useRef } from "react";
import type { IssueDto } from "@smartmet-layer-editor/server/dto";
import { docAt, docText, schemaCompletion, type CompletionDeps } from "../edit/completion";

export interface Mark { from: number; to: number; className: string; title?: string }
export interface CodeViewProps {
  text: string;
  /** lineNumbers[i] replaces the gutter number of display line i + 1. */
  lineNumbers?: number[];
  marks?: Mark[];
  /** Keys are display lines. */
  issueLines?: Map<number, IssueDto[]>;
  tooltip?: (pos: number) => { text: string; link?: string } | undefined;
  /** Display line to highlight. */
  highlightLine?: number;
  scrollTo?: { line?: number; pos?: number };
  /** Called with the document position that was scrolled to. */
  onScrolled?: (pos: number) => void;
  /** Editable, with an undo history local to the editor (cleared when the text is reset). */
  editable?: boolean;
  /** Called with the editor's text after each user change. */
  onChange?: (text: string) => void;
  /** Layer-schema member completion and hover docs; `includes` also completes the names after "json:". */
  schema?: CompletionDeps;
  /** Ctrl/Cmd-S. */
  onSave?: () => void;
  /** Changing it resets the editor to `text` even when `text` is unchanged (discarding edits). */
  resetKey?: number;
}

/** Marks a programmatic document replacement (not a user change). */
const reset = Annotation.define<boolean>();

const RANK = { error: 0, warning: 1, info: 2 } as const;

class IssueMarker extends GutterMarker {
  constructor(readonly severity: IssueDto["severity"], readonly title: string) { super(); }
  eq(o: GutterMarker) { return o instanceof IssueMarker && o.severity === this.severity && o.title === this.title; }
  toDOM() {
    const el = document.createElement("span");
    el.className = `cm-issue-marker ${this.severity}`;
    el.title = this.title;
    el.textContent = "●";
    return el;
  }
}

// Gutter markers and decorations live in fields that map through edits, so they follow the text while
// the user types (and never point past the end of a shortened document).
function issueGutter(doc: EditorState["doc"], issueLines: Map<number, IssueDto[]>): Extension {
  const ranges = [...issueLines].filter(([line]) => line >= 1 && line <= doc.lines).sort((a, b) => a[0] - b[0]).map(([line, issues]) => {
    const worst = issues.reduce((w, i) => (RANK[i.severity] < RANK[w] ? i.severity : w), issues[0].severity);
    return new IssueMarker(worst, issues.map((i) => `${i.severity} ${i.code}: ${i.message}`).join("\n")).range(doc.line(line).from);
  });
  const field = StateField.define<RangeSet<GutterMarker>>({ create: () => RangeSet.of(ranges), update: (set, tr) => set.map(tr.changes) });
  return [field, gutter({ class: "cm-issues", markers: (v) => v.state.field(field) })];
}

const mappedDecorations = (set: DecorationSet): Extension => StateField.define<DecorationSet>({
  create: () => set, update: (d, tr) => d.map(tr.changes), provide: (f) => EditorView.decorations.from(f) });

const scrollEffect = (pos: number) => EditorView.scrollIntoView(pos, { y: "center" });

const buildMarks = (doc: EditorState["doc"], marks?: Mark[]): Extension => !marks?.length ? [] : mappedDecorations(Decoration.set(
  marks.filter((m) => m.from < m.to && m.to <= doc.length)
    .map((m) => Decoration.mark({ class: m.className, attributes: m.title ? { title: m.title } : undefined }).range(m.from, m.to)),
  true,
));

// Toggling read-only keeps the history (its own compartment): undo still works after e.g. a refused
// save. Undo/redo commands do nothing while the state is read-only.
const writable = (editable: boolean): Extension => [EditorState.readOnly.of(!editable), EditorView.editable.of(editable)];
// Mod-s is handled (and so kept from the browser) only when `save` runs, i.e. where there is something to
// save: no preventDefault on the binding itself, a handled key is prevented by the keymap anyway.
const keys = (save: () => boolean): Extension => keymap.of([{ key: "Mod-s", run: save }, ...historyKeymap, ...defaultKeymap]);

export function CodeView(props: CodeViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | undefined>(undefined);
  const comps = useRef({ nums: new Compartment(), marks: new Compartment(), issues: new Compartment(), hl: new Compartment(), edit: new Compartment(), hist: new Compartment() });
  const tooltipRef = useRef(props.tooltip);
  tooltipRef.current = props.tooltip;
  const scrolled = useRef(props.onScrolled);
  scrolled.current = props.onScrolled;
  const changed = useRef(props.onChange);
  changed.current = props.onChange;
  const saveRef = useRef(props.onSave);
  saveRef.current = props.onSave;
  const schemaRef = useRef(props.schema);
  schemaRef.current = props.schema;
  // Ctrl/Cmd-S is ours only where there is something to save (the browser's otherwise).
  const save = useRef(() => { if (!saveRef.current) return false; saveRef.current(); return true; }).current;

  const { text, lineNumbers: nums, marks, issueLines, editable = false, resetKey } = props;

  // One view for the component's lifetime, so a refetch with equal text keeps selection and scroll.
  useEffect(() => {
    const c = comps.current;
    const state = EditorState.create({ doc: text, extensions: [
      json(),
      c.edit.of(writable(editable)), c.hist.of(history()), keys(save),
      c.nums.of([]), c.marks.of([]), c.issues.of([]), c.hl.of([]),
      EditorView.updateListener.of((u) => {
        if (u.docChanged && !u.transactions.some((t) => t.annotation(reset))) changed.current?.(u.state.doc.toString());
      }),
      autocompletion({ override: [schemaCompletion(() => schemaRef.current)], activateOnTyping: true }),
      hoverTooltip((v, pos) => {
        let t = tooltipRef.current?.(pos);
        let range: { from: number; to: number } | undefined;
        if (!t && schemaRef.current) {
          const d = docAt(v.state.doc.toString(), pos);
          if (d) { t = { text: docText(d.doc) }; range = d; }
        }
        if (!t) return null;
        return { pos: range?.from ?? pos, end: range?.to, create: () => {
          const dom = document.createElement("div");
          dom.className = "cm-code-tooltip";
          dom.append(t.text);
          if (t.link) {
            const a = document.createElement("a");
            a.href = t.link;
            a.textContent = " open";
            dom.append(a);
          }
          return { dom };
        } };
      }),
    ] });
    const v = new EditorView({ state, parent: host.current! });
    view.current = v;
    return () => { v.destroy(); view.current = undefined; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const v = view.current;
    if (v) v.dispatch({ effects: comps.current.edit.reconfigure(writable(editable)) });
  }, [editable]);

  // A new text (or reset) replaces the document, keeping the cursor's line. The editor's local undo
  // history is dropped whenever the text prop changes (it described the old text), also when the
  // document already equals the new text (after a save).
  const last = useRef({ text, resetKey });
  useEffect(() => {
    const v = view.current;
    const prev = last.current;
    last.current = { text, resetKey };
    if (!v || (prev.text === text && prev.resetKey === resetKey)) return;
    const c = comps.current;
    v.dispatch({ effects: c.hist.reconfigure([]) });
    if (v.state.doc.toString() !== text) {
      const line = v.state.doc.lineAt(v.state.selection.main.head).number;
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text }, annotations: reset.of(true) });
      v.dispatch({ selection: { anchor: v.state.doc.line(Math.min(line, v.state.doc.lines)).from } });
    }
    v.dispatch({ effects: c.hist.reconfigure(history()) });
  }, [text, resetKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const c = comps.current;
    v.dispatch({ effects: [
      c.nums.reconfigure(lineNumbers({ formatNumber: (n) => String(nums?.[n - 1] ?? n) })),
      c.marks.reconfigure(buildMarks(v.state.doc, marks)),
      c.issues.reconfigure(issueLines?.size ? issueGutter(v.state.doc, issueLines) : []),
    ] });
  }, [text, nums, marks, issueLines]);

  const { highlightLine } = props;
  useEffect(() => {
    const v = view.current;
    if (!v) return;
    const doc = v.state.doc;
    const ext = highlightLine === undefined ? [] : mappedDecorations(
      Decoration.set([Decoration.line({ class: "cm-hl-line" }).range(doc.line(Math.max(1, Math.min(highlightLine, doc.lines))).from)]));
    v.dispatch({ effects: comps.current.hl.reconfigure(ext) });
  }, [text, highlightLine]);

  const { scrollTo } = props;
  useEffect(() => {
    const v = view.current;
    if (!v || !scrollTo) return;
    let pos = scrollTo.pos;
    if (pos === undefined && scrollTo.line !== undefined) {
      pos = v.state.doc.line(Math.max(1, Math.min(scrollTo.line, v.state.doc.lines))).from;
    }
    if (pos === undefined) return;
    pos = Math.min(pos, v.state.doc.length);
    v.dispatch({ selection: { anchor: pos }, effects: scrollEffect(pos) as StateEffect<unknown> });
    scrolled.current?.(pos);
  }, [scrollTo]);

  return <div className="codeview" ref={host} />;
}
