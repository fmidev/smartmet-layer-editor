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
  const width = opts.width ?? 100;
  const indentSize = opts.indent ?? 2;
  const doc = parseJsonDoc(text);
  if (!doc.tree || doc.issues.some((i) => i.code === "json-syntax")) return text;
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

  function print(n: Node, level: number, headLen: number, tail: number): string {
    if (n.type !== "object" && n.type !== "array") return raw(n);
    const ind = " ".repeat(level * indentSize);
    const s = single(n);
    if (s !== undefined && ind.length + headLen + s.length + tail <= width) return s;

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

    const lines: string[] = [];
    kids.forEach((k, i) => {
      for (const c of leading[i]) lines.push(innerInd + c.text);
      const comma = i < kids.length - 1 ? "," : "";
      let body: string;
      if (k.type === "property") {
        const head = `${raw(k.children![0])}: `;
        body = head + print(k.children![1], level + 1, head.length, comma.length);
      } else body = print(k, level + 1, 0, comma.length);
      const tr = trailing[i].map((c) => " " + c.text).join("");
      lines.push(innerInd + body + comma + tr);
    });
    for (const c of dangling) lines.push(innerInd + c.text);
    if (lines.length === 0) return open + close;
    return `${open}\n${lines.join("\n")}\n${ind}${close}`;
  }

  const root = doc.tree;
  const rootEnd = root.offset + root.length;
  const head = comments.filter((c) => c.end <= root.offset).map((c) => c.text + "\n");
  const after = comments.filter((c) => c.start >= rootEnd);
  let out = head.join("") + print(root, 0, 0, 0);
  let prevEnd = rootEnd;
  for (const c of after) {
    const sameLine = /^[ \t]*$/.test(text.slice(prevEnd, c.start));
    out += (sameLine ? " " : "\n") + c.text;
    prevEnd = c.end;
  }
  return out;
}
