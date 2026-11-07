import type { JsonPath, Origin } from "../types.js";
import type { RNode } from "../resolve/rnode.js";
import type { CompactOptions } from "./compact.js";

/** The text range of one node of a resolved tree, with its path in that tree and where it came from. */
export interface ResolvedSpan {
  from: number;
  to: number;
  path: JsonPath;
  origin: Origin;
}

interface Rendered {
  text: string;
  spans: ResolvedSpan[]; // offsets relative to the start of `text`, parents first
}

const shift = (spans: ResolvedSpan[], by: number): ResolvedSpan[] =>
  spans.map((s) => ({ ...s, from: s.from + by, to: s.to + by }));

function children(n: RNode & { kind: "object" | "array" }): [string | number, RNode, string | undefined][] {
  return n.kind === "object"
    ? [...n.entries].map(([k, v]) => [k, v, JSON.stringify(k)])
    : n.items.map((v, i) => [i, v, undefined]);
}

/**
 * Display of a resolved tree as JSON, with the text range of every node. Layout follows
 * formatCompact: a container is one line when it fits in `width`, else one member per line.
 * (The layout is kept separate from formatCompact's, which also places source comments.)
 */
export function formatResolved(node: RNode, opts: CompactOptions = {}): { text: string; spans: ResolvedSpan[] } {
  const width = opts.width ?? 100;
  const indentSize = opts.indent ?? 2;

  function layout(n: RNode, path: JsonPath, level: number, headLen: number, tail: number, oneLine: boolean): Rendered {
    if (n.kind === "scalar") {
      const text = JSON.stringify(n.value);
      return { text, spans: [{ from: 0, to: text.length, path, origin: n.origin }] };
    }
    const open = n.kind === "object" ? "{" : "[";
    const close = n.kind === "object" ? "}" : "]";
    const kids = children(n);
    if (kids.length === 0) {
      const text = open + close;
      return { text, spans: [{ from: 0, to: 2, path, origin: n.origin }] };
    }
    if (!oneLine) {
      const one = layout(n, path, level, headLen, tail, true);
      if (level * indentSize + headLen + one.text.length + tail <= width) return one;
    }
    const spans: ResolvedSpan[] = [];
    let text: string;
    if (oneLine) {
      text = open + " ";
      kids.forEach(([k, v, key], i) => {
        if (i > 0) text += ", ";
        const head = key === undefined ? "" : key + ": ";
        text += head;
        const r = layout(v, [...path, k], 0, 0, 0, true);
        spans.push(...shift(r.spans, text.length));
        text += r.text;
      });
      text += " " + close;
    } else {
      const ind = " ".repeat((level + 1) * indentSize);
      text = open + "\n";
      kids.forEach(([k, v, key], i) => {
        const head = key === undefined ? "" : key + ": ";
        const comma = i < kids.length - 1 ? "," : "";
        text += ind + head;
        const r = layout(v, [...path, k], level + 1, head.length, comma.length, false);
        spans.push(...shift(r.spans, text.length));
        text += r.text + comma + "\n";
      });
      text += " ".repeat(level * indentSize) + close;
    }
    return { text, spans: [{ from: 0, to: text.length, path, origin: n.origin }, ...spans] };
  }

  const r = layout(node, [], 0, 0, 0, false);
  return { text: r.text, spans: r.spans };
}
