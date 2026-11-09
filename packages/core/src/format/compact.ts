import { createScanner, SyntaxKind, type Node } from "jsonc-parser";
import { parseJsonDoc } from "../jsondoc/parse.js";

export interface CompactOptions {
  width?: number;
  indent?: number;
}

interface Comment {
  start: number;
  end: number;
  text: string;
}

function collectComments(text: string): Comment[] {
  const sc = createScanner(text, false);
  const out: Comment[] = [];
  for (let k = sc.scan(); k !== SyntaxKind.EOF; k = sc.scan()) {
    if (k === SyntaxKind.LineCommentTrivia || k === SyntaxKind.BlockCommentTrivia) {
      const start = sc.getTokenOffset();
      const len = sc.getTokenLength();
      out.push({ start, end: start + len, text: text.slice(start, start + len) });
    }
  }
  return out;
}

/**
 * Display-only formatter: containers are printed on one line when they hold no
 * comment, no multi-line child, and fit in `width`; otherwise one member per line.
 */
export function formatCompact(text: string, opts: CompactOptions = {}): string {
  return formatCompactMapped(text, opts).text;
}

/** A display line (its text may hold newlines from a block comment) and the source offset it starts at. */
interface Line {
  text: string;
  off: number;
}

/**
 * Like formatCompact, also returning for each display line the 1-based source line of its first
 * token or comment. Unparseable text is returned unchanged with the identity mapping.
 */
export function formatCompactMapped(
  text: string,
  opts: CompactOptions = {}
): { text: string; sourceLines: number[] } {
  const doc = parseJsonDoc(text);
  if (!doc.tree || doc.issues.some((i) => i.code === "json-syntax")) {
    return { text, sourceLines: text.split("\n").map((_, i) => i + 1) };
  }
  return layout(text, doc.tree, opts);
}

/**
 * The number of display lines formatCompact gives each container value of a parsed document
 * (its jsonc-parser tree), at the value's own nesting level. Containers inside a value printed on
 * one line are not listed (they share that line). Leading comments of a member are counted in
 * its parent, as they are printed there.
 */
export function compactLineCounts(text: string, tree: Node, opts: CompactOptions = {}): Map<Node, number> {
  const out = new Map<Node, number>();
  layout(text, tree, opts, (n, lines) => out.set(n, lines));
  return out;
}

function layout(
  text: string,
  tree: Node,
  opts: CompactOptions,
  onContainer?: (n: Node, lines: number) => void
): { text: string; sourceLines: number[] } {
  const width = opts.width ?? 100;
  const indentSize = opts.indent ?? 2;
  const comments = collectComments(text);

  const raw = (n: Node) => text.slice(n.offset, n.offset + n.length);
  const inRange = (c: Comment, n: Node) => c.start >= n.offset && c.end <= n.offset + n.length;

  /** One-line text of a node, or undefined if it holds a comment. */
  function single(n: Node): string | undefined {
    if (n.type !== "object" && n.type !== "array") return raw(n);
    if (comments.some((c) => inRange(c, n))) return undefined;
    const kids = n.children ?? [];
    const open = n.type === "object" ? "{" : "[";
    const close = n.type === "object" ? "}" : "]";
    if (kids.length === 0) return open + close;
    const parts: string[] = [];
    for (const k of kids) {
      const s = member(k, single);
      if (s === undefined) return undefined;
      parts.push(s);
    }
    return `${open} ${parts.join(", ")} ${close}`;
  }

  function member(k: Node, f: (n: Node) => string | undefined): string | undefined {
    if (k.type === "property") {
      const v = f(k.children![1]);
      return v === undefined ? undefined : `${raw(k.children![0])}: ${v}`;
    }
    return f(k);
  }

  /** Lines of a node; the first is not indented (the caller prefixes it), later ones are. */
  function print(n: Node, level: number, headLen: number, tail: number): Line[] {
    if (n.type !== "object" && n.type !== "array") return [{ text: raw(n), off: n.offset }];
    const ind = " ".repeat(level * indentSize);
    const s = single(n);
    if (s !== undefined && ind.length + headLen + s.length + tail <= width) {
      onContainer?.(n, 1);
      return [{ text: s, off: n.offset }];
    }

    const kids = n.children ?? [];
    const open = n.type === "object" ? "{" : "[";
    const close = n.type === "object" ? "}" : "]";
    const innerInd = " ".repeat((level + 1) * indentSize);
    const nestedKids = kids.map((k) => (k.type === "property" ? k.children![1] : k));
    // comments owned by this container: inside it, not inside a nested container's body
    const own = comments.filter(
      (c) =>
        inRange(c, n) &&
        !nestedKids.some((v) => (v.type === "object" || v.type === "array") && c.start > v.offset && c.end < v.offset + v.length)
    );
    const leading: Comment[][] = kids.map(() => []);
    const trailing: Comment[][] = kids.map(() => []);
    const dangling: Comment[] = [];
    for (const c of own) {
      let prev = -1;
      kids.forEach((k, i) => {
        if (k.offset + k.length <= c.start) prev = i;
      });
      const sameLine =
        prev >= 0 && /^[ \t,]*$/.test(text.slice(kids[prev].offset + kids[prev].length, c.start));
      if (sameLine) {
        trailing[prev].push(c);
        continue;
      }
      const next = kids.findIndex((k) => k.offset + k.length > c.start);
      if (next >= 0) leading[next].push(c);
      else dangling.push(c);
    }

    const lines: Line[] = [];
    kids.forEach((k, i) => {
      for (const c of leading[i]) lines.push({ text: innerInd + c.text, off: c.start });
      const comma = i < kids.length - 1 ? "," : "";
      let sub: Line[];
      let head = "";
      if (k.type === "property") {
        head = `${raw(k.children![0])}: `;
        sub = print(k.children![1], level + 1, head.length, comma.length);
      } else sub = print(k, level + 1, 0, comma.length);
      const tr = trailing[i].map((c) => " " + c.text).join("");
      const last = sub.length - 1;
      sub.forEach((l, j) => {
        let t = l.text;
        if (j === 0) t = innerInd + head + t;
        if (j === last) t += comma + tr;
        lines.push({ text: t, off: j === 0 ? k.offset : l.off });
      });
    });
    for (const c of dangling) lines.push({ text: innerInd + c.text, off: c.start });
    if (lines.length === 0) {
      onContainer?.(n, 1);
      return [{ text: open + close, off: n.offset }];
    }
    // A block comment spanning lines is one Line holding newlines.
    let count = 2;
    for (const l of lines) count += countLines(l.text);
    onContainer?.(n, count);
    return [
      { text: open, off: n.offset },
      ...lines,
      { text: ind + close, off: n.offset + n.length - 1 },
    ];
  }

  const root = tree;
  const rootEnd = root.offset + root.length;
  const out: Line[] = [];
  for (const c of comments) if (c.end <= root.offset) out.push({ text: c.text, off: c.start });
  const body = print(root, 0, 0, 0);
  out.push(...body);
  let prevEnd = rootEnd;
  for (const c of comments.filter((c) => c.start >= rootEnd)) {
    const sameLine = /^[ \t]*$/.test(text.slice(prevEnd, c.start));
    if (sameLine) out[out.length - 1].text += " " + c.text;
    else out.push({ text: c.text, off: c.start });
    prevEnd = c.end;
  }

  const lineStarts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) lineStarts.push(i + 1);
  const lineOf = (off: number) => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= off) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };
  const sourceLines: number[] = [];
  for (const l of out) {
    const first = lineOf(l.off);
    l.text.split("\n").forEach((_, k) => sourceLines.push(first + k));
  }
  return { text: out.map((l) => l.text).join("\n"), sourceLines };
}

function countLines(s: string): number {
  let n = 1;
  for (let i = s.indexOf("\n"); i >= 0; i = s.indexOf("\n", i + 1)) n++;
  return n;
}
