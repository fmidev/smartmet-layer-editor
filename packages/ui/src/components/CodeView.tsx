import { json } from "@codemirror/lang-json";
import { Compartment, EditorState, RangeSet, StateEffect, type Extension } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, gutter, hoverTooltip, lineNumbers } from "@codemirror/view";
import { useEffect, useRef } from "react";
import type { IssueDto } from "@smartmet-layer-editor/server/dto";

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
}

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

function issueGutter(doc: EditorState["doc"], issueLines: Map<number, IssueDto[]>): Extension {
  const ranges = [...issueLines].filter(([line]) => line >= 1 && line <= doc.lines).sort((a, b) => a[0] - b[0]).map(([line, issues]) => {
    const worst = issues.reduce((w, i) => (RANK[i.severity] < RANK[w] ? i.severity : w), issues[0].severity);
    return new IssueMarker(worst, issues.map((i) => `${i.severity} ${i.code}: ${i.message}`).join("\n")).range(doc.line(line).from);
  });
  const set = RangeSet.of(ranges);
  return gutter({ class: "cm-issues", markers: () => set });
}

const scrollEffect = (pos: number) => EditorView.scrollIntoView(pos, { y: "center" });

const buildMarks = (doc: EditorState["doc"], marks?: Mark[]): Extension => !marks?.length ? [] : EditorView.decorations.of(Decoration.set(
  marks.filter((m) => m.from < m.to && m.to <= doc.length)
    .map((m) => Decoration.mark({ class: m.className, attributes: m.title ? { title: m.title } : undefined }).range(m.from, m.to)),
  true,
));

export function CodeView(props: CodeViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | undefined>(undefined);
  const comps = useRef({ nums: new Compartment(), marks: new Compartment(), issues: new Compartment(), hl: new Compartment() });
  const tooltipRef = useRef(props.tooltip);
  tooltipRef.current = props.tooltip;
  const scrolled = useRef(props.onScrolled);
  scrolled.current = props.onScrolled;

  const { text, lineNumbers: nums, marks, issueLines } = props;

  // One view for the component's lifetime, so a refetch with equal text keeps selection and scroll.
  useEffect(() => {
    const c = comps.current;
    const state = EditorState.create({ doc: text, extensions: [
      json(),
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      c.nums.of([]), c.marks.of([]), c.issues.of([]), c.hl.of([]),
      hoverTooltip((_v, pos) => {
        const t = tooltipRef.current?.(pos);
        if (!t) return null;
        return { pos, create: () => {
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
    if (v && v.state.doc.toString() !== text) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } });
  }, [text]);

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
    const ext = highlightLine === undefined ? [] : EditorView.decorations.of(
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
