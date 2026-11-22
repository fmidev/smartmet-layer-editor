import { createScanner, getNodeValue, SyntaxKind, type Node } from "jsonc-parser";
import type { JsonPath, JsonValue } from "../types.js";
import { parseJsonDoc } from "./parse.js";

export type JsonEdit =
  | { op: "set"; path: JsonPath; value: JsonValue }
  | { op: "remove"; path: JsonPath }
  | { op: "insert"; path: JsonPath; index: number; value: JsonValue };

export type EditResult = { ok: true; text: string; changed: boolean } | { ok: false; reason: string };

/** One text replacement. */
interface Op { offset: number; length: number; replacement: string }

const UNIT = "  ";

/** The file's own indentation step: the indentation of the first indented line, if it is all spaces or one tab. */
function indentUnit(text: string): string {
  const m = /\n([ \t]+)\S/.exec(text);
  const w = m?.[1];
  return w !== undefined && (/^ {1,8}$/.test(w) || w === "\t") ? w : UNIT;
}

class Refusal extends Error {}
const refuse = (reason: string): never => {
  throw new Refusal(reason);
};

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** Text-aware helpers for one document. */
class Ctx {
  readonly eol: string;
  readonly unit: string;
  constructor(readonly text: string) {
    this.eol = text.includes("\r\n") ? "\r\n" : "\n";
    this.unit = indentUnit(text);
  }
  lineStart(i: number): number {
    return this.text.lastIndexOf("\n", i - 1) + 1;
  }
  /** Leading whitespace of the line containing offset i. */
  lead(i: number): string {
    return /^[ \t]*/.exec(this.text.slice(this.lineStart(i)))![0];
  }
  /** Indentation for a new item at index: a sibling's when it starts its line, else one level inside the container. */
  itemIndent(cont: Node, index: number): string {
    const items = cont.children ?? [];
    const sib = items[Math.min(index, items.length - 1)];
    return sib && this.startsLine(sib.offset) ? this.lead(sib.offset) : this.lead(cont.offset) + this.unit;
  }
  /** True when only whitespace precedes offset i on its line. */
  startsLine(i: number): boolean {
    return /^[ \t]*$/.test(this.text.slice(this.lineStart(i), i));
  }
  /** Value text, 2-space indented, continuation lines prefixed with indent. */
  serialize(value: JsonValue, indent: string): string {
    return JSON.stringify(value, null, this.unit).split("\n").join(this.eol + indent);
  }
  /** Offset of a comma that is the next significant token at or after pos, else undefined. */
  commaAfter(pos: number): number | undefined {
    const sc = createScanner(this.text, true);
    sc.setPosition(pos);
    return sc.scan() === SyntaxKind.CommaToken ? sc.getTokenOffset() : undefined;
  }
  /** End of a comment that starts on the same line after pos (skipping blanks), or pos if none. */
  sameLineCommentEnd(pos: number): number {
    const t = this.text;
    let i = pos;
    while (t[i] === " " || t[i] === "\t") i++;
    if (t.startsWith("//", i)) {
      while (i < t.length && t[i] !== "\n" && t[i] !== "\r") i++;
      return i;
    }
    if (t.startsWith("/*", i)) {
      const e = t.indexOf("*/", i + 2);
      if (e >= 0 && !/[\r\n]/.test(t.slice(i, e))) return e + 2;
    }
    return pos;
  }
  /** If only blanks remain on the line after pos, the offset just past the line break (or text end). */
  lineEndAfter(pos: number): number | undefined {
    const t = this.text;
    let i = pos;
    while (t[i] === " " || t[i] === "\t") i++;
    if (i >= t.length) return t.length;
    if (t[i] === "\r" && t[i + 1] === "\n") return i + 2;
    if (t[i] === "\n" || t[i] === "\r") return i + 1;
    return undefined;
  }
}

type Located =
  | { kind: "found"; node: Node }
  | { kind: "missing"; anc: Node; depth: number }
  | { kind: "mismatch" };

/** Resolve path; refuses when a key on the way occurs more than once. */
function locate(tree: Node, path: JsonPath): Located {
  let cur = tree;
  for (let i = 0; i < path.length; i++) {
    const seg = path[i]!;
    if (cur.type === "object" && typeof seg === "string") {
      const props = (cur.children ?? []).filter((p) => p.children?.[0]?.value === seg);
      if (props.length > 1) return refuse(`duplicate key: ${JSON.stringify(seg)}`);
      if (props.length === 0) return { kind: "missing", anc: cur, depth: i };
      cur = props[0]!.children![1]!;
    } else if (cur.type === "array" && typeof seg === "number") {
      const child = Number.isInteger(seg) && seg >= 0 ? cur.children?.[seg] : undefined;
      if (!child) return { kind: "missing", anc: cur, depth: i };
      cur = child;
    } else return { kind: "mismatch" };
  }
  return { kind: "found", node: cur };
}

/** Insert `item` (already serialized) into container `cont` at `index` (items are array elements or properties). */
function insertItem(c: Ctx, cont: Node, index: number, item: string): Op[] {
  const t = c.text;
  const items = cont.children ?? [];
  if (items.length === 0) {
    const open = cont.offset + 1;
    const close = cont.offset + cont.length - 1;
    const closeIndent = c.lead(cont.offset);
    const ind = closeIndent + c.unit;
    const between = t.slice(open, close);
    if (/^\s*$/.test(between)) return [{ offset: open, length: between.length, replacement: c.eol + ind + item + c.eol + closeIndent }];
    // Comments inside: keep them, add the item right after the opening bracket.
    return [{ offset: open, length: 0, replacement: c.eol + ind + item }];
  }
  if (index < items.length) {
    const n = items[index]!;
    if (c.startsLine(n.offset)) {
      const ind = c.lead(n.offset);
      return [{ offset: c.lineStart(n.offset), length: 0, replacement: ind + item + "," + c.eol }];
    }
    return [{ offset: n.offset, length: 0, replacement: item + ", " }];
  }
  const last = items[items.length - 1]!;
  const end = last.offset + last.length;
  const comma = c.commaAfter(end);
  if (!c.startsLine(last.offset)) {
    return comma === undefined
      ? [{ offset: end, length: 0, replacement: ", " + item }]
      : [{ offset: comma + 1, length: 0, replacement: " " + item }];
  }
  const sep = c.eol + c.lead(last.offset);
  if (comma !== undefined) {
    const tail = c.sameLineCommentEnd(comma + 1);
    return [{ offset: tail, length: 0, replacement: sep + item }];
  }
  // Comma right after the value; a trailing comment stays on its line, the new item follows it.
  const tail = c.sameLineCommentEnd(end);
  return [{ offset: end, length: tail - end, replacement: "," + t.slice(end, tail) + sep + item }];
}

/** Remove one item (array element or property) from its container. */
function removeItem(c: Ctx, cont: Node, target: Node): Op[] {
  const t = c.text;
  const items = cont.children ?? [];
  const idx = items.indexOf(target);
  const start = target.offset;
  const end = start + target.length;
  const last = idx === items.length - 1;
  const comma = c.commaAfter(end);

  if (c.startsLine(start)) {
    const tailStart = comma !== undefined ? comma + 1 : end;
    const lineEnd = c.lineEndAfter(c.sameLineCommentEnd(tailStart));
    if (lineEnd !== undefined) {
      const ops: Op[] = [{ offset: c.lineStart(start), length: lineEnd - c.lineStart(start), replacement: "" }];
      if (last && comma === undefined && idx > 0) {
        const prev = items[idx - 1]!;
        const before = c.commaAfter(prev.offset + prev.length);
        if (before !== undefined) ops.push({ offset: before, length: 1, replacement: "" });
      }
      return ops;
    }
  }
  if (comma !== undefined) {
    let e = comma + 1;
    while (t[e] === " " || t[e] === "\t") e++;
    return [{ offset: start, length: e - start, replacement: "" }];
  }
  if (idx > 0) {
    const prev = items[idx - 1]!;
    const before = c.commaAfter(prev.offset + prev.length);
    if (before !== undefined) return [{ offset: before, length: end - before, replacement: "" }];
  }
  return [{ offset: start, length: end - start, replacement: "" }];
}

function applyOps(text: string, ops: Op[]): string {
  let out = text;
  for (const o of [...ops].sort((a, b) => b.offset - a.offset)) out = out.slice(0, o.offset) + o.replacement + out.slice(o.offset + o.length);
  return out;
}

/** Same operation on the plain value, used to verify the text edit. */
function expectedValue(value: JsonValue, e: JsonEdit): JsonValue {
  const root = structuredClone(value) as JsonValue;
  if (e.op === "set" && e.path.length === 0) return e.value;
  const parentPath = e.op === "insert" ? e.path : e.path.slice(0, -1);
  let cur: any = root;
  for (const s of parentPath) {
    if (e.op === "set" && (cur[s] === undefined || cur[s] === null || typeof cur[s] !== "object")) cur[s] = {};
    cur = cur[s];
  }
  if (e.op === "insert") cur.splice(e.index, 0, e.value);
  else {
    const k = e.path[e.path.length - 1]!;
    if (e.op === "set") cur[k] = e.value;
    else if (Array.isArray(cur)) cur.splice(k as number, 1);
    else delete cur[k];
  }
  return root;
}

function applyOne(text: string, e: JsonEdit): string {
  const doc = parseJsonDoc(text);
  if (doc.issues.some((i) => i.code === "json-syntax") || !doc.tree) return refuse("syntax error in file");
  const tree = doc.tree;
  const c = new Ctx(text);
  const notFound = () => refuse(`path not found: ${JSON.stringify(e.path)}`);
  let ops: Op[];

  if (e.op === "set") {
    const loc = locate(tree, e.path);
    if (loc.kind === "found") {
      if (deepEqual(getNodeValue(loc.node), e.value)) return text;
      ops = [{ offset: loc.node.offset, length: loc.node.length, replacement: c.serialize(e.value, c.lead(loc.node.offset)) }];
    } else if (loc.kind === "mismatch") return notFound();
    else {
      const { anc, depth } = loc;
      if (anc.type === "array") {
        if (depth === e.path.length - 1) return refuse(`index out of range: ${String(e.path[depth])}`);
        return notFound();
      }
      let v: JsonValue = e.value;
      for (let i = e.path.length - 1; i > depth; i--) {
        if (typeof e.path[i] !== "string") return notFound();
        v = { [e.path[i] as string]: v };
      }
      const ind = c.itemIndent(anc, (anc.children ?? []).length);
      ops = insertItem(c, anc, (anc.children ?? []).length, JSON.stringify(e.path[depth]) + ": " + c.serialize(v, ind));
    }
  } else if (e.op === "remove") {
    if (e.path.length === 0) return notFound();
    const loc = locate(tree, e.path);
    if (loc.kind !== "found") return notFound();
    const parent = loc.node.parent!;
    const target = parent.type === "property" ? parent : loc.node;
    const cont = parent.type === "property" ? parent.parent! : parent;
    ops = removeItem(c, cont, target);
  } else {
    const loc = locate(tree, e.path);
    if (loc.kind !== "found" || loc.node.type !== "array") return refuse(`not an array: ${JSON.stringify(e.path)}`);
    const arr = loc.node;
    const len = arr.children?.length ?? 0;
    if (!Number.isInteger(e.index) || e.index < 0 || e.index > len) return refuse(`index out of range: ${e.index} (length ${len})`);
    ops = insertItem(c, arr, e.index, c.serialize(e.value, c.itemIndent(arr, e.index)));
  }

  const out = applyOps(text, ops);
  // Safety net: the result must parse and hold exactly the intended value.
  const after = parseJsonDoc(out);
  if (after.issues.some((i) => i.code === "json-syntax") || after.value === undefined || !deepEqual(after.value, expectedValue(doc.value as JsonValue, e)))
    return refuse("edit would corrupt the document");
  return out;
}

export function applyJsonEdits(text: string, edits: JsonEdit[]): EditResult {
  let cur = text;
  try {
    for (const e of edits) cur = applyOne(cur, e);
  } catch (err) {
    return { ok: false, reason: err instanceof Refusal ? err.message : `edit failed: ${(err as Error).message}` };
  }
  return { ok: true, text: cur, changed: cur !== text };
}
