import { json } from "@codemirror/lang-json";
import { EditorState, RangeSet, StateEffect, type Extension } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, gutter, hoverTooltip, lineNumbers } from "@codemirror/view";
import { useEffect, useRef } from "react";
import type { IssueDto } from "@tessera/server/dto";

export interface Mark { from: number; to: number; className: string; title?: string }
export interface CodeViewProps {
  text: string;
  /** lineNumbers[i] replaces the gutter number of display line i + 1. */
  lineNumbers?: number[];
  marks?: Mark[];
  /** Keys are display lines. */
  issueLines?: Map<number, IssueDto[]>;
  tooltip?: (pos: number) => { text: string; link?: string } | undefined;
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

export function CodeView(props: CodeViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | undefined>(undefined);
  const tooltipRef = useRef(props.tooltip);
  tooltipRef.current = props.tooltip;
  const scrolled = useRef(props.onScrolled);
  scrolled.current = props.onScrolled;

  const { text, lineNumbers: nums, marks, issueLines } = props;

  useEffect(() => {
    const doc = EditorState.create({ doc: text }).doc;
    const ext: Extension[] = [
      json(),
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      lineNumbers({ formatNumber: (n) => String(nums?.[n - 1] ?? n) }),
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
    ];
    if (issueLines?.size) ext.push(issueGutter(doc, issueLines));
    if (marks?.length) {
      const deco = Decoration.set(
        marks.filter((m) => m.from < m.to && m.to <= doc.length)
          .map((m) => Decoration.mark({ class: m.className, attributes: m.title ? { title: m.title } : undefined }).range(m.from, m.to)),
        true,
      );
      ext.push(EditorView.decorations.of(deco));
    }
    const state = EditorState.create({ doc: text, extensions: ext });
    if (!view.current) view.current = new EditorView({ state, parent: host.current! });
    else view.current.setState(state);
  }, [text, nums, marks, issueLines]);

  useEffect(() => () => { view.current?.destroy(); view.current = undefined; }, []);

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
  }, [scrollTo, text]);

  return <div className="codeview" ref={host} />;
}
