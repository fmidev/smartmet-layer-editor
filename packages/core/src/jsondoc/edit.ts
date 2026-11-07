import { applyEdits, findNodeAtLocation, getNodeValue, modify, type ModificationOptions, type Node } from "jsonc-parser";
import type { JsonPath, JsonValue } from "../types.js";
import { parseJsonDoc } from "./parse.js";

export type JsonEdit =
  | { op: "set"; path: JsonPath; value: JsonValue }
  | { op: "remove"; path: JsonPath }
  | { op: "insert"; path: JsonPath; index: number; value: JsonValue };

export type EditResult = { ok: true; text: string; changed: boolean } | { ok: false; reason: string };

const SPACES: ModificationOptions["formattingOptions"] = { insertSpaces: true, tabSize: 2, eol: "\n" };
const TABS: ModificationOptions["formattingOptions"] = { insertSpaces: false, tabSize: 1, eol: "\n" };

/** Tab if the first indented line of the file starts with a tab, else 2 spaces. */
function indentUnit(text: string): string {
  const m = /^[ \t]+(?=\S)/m.exec(text);
  return m && m[0].startsWith("\t") ? "\t" : "  ";
}

function serialize(value: JsonValue, indent: string, unit: string): string {
  return JSON.stringify(value, null, unit).split("\n").join("\n" + indent);
}

/** Minimal text edit that inserts value at index in the array node. */
function insertEdit(text: string, arr: Node, index: number, value: JsonValue): { offset: number; length: number; replacement: string } {
  const unit = indentUnit(text);
  const items = arr.children ?? [];
  const lineStart = (i: number) => text.lastIndexOf("\n", i - 1) + 1;
  const lead = (i: number) => /^[ \t]*/.exec(text.slice(lineStart(i)))![0];
  const onOwnLine = (n: Node) => /^[ \t]*$/.test(text.slice(lineStart(n.offset), n.offset));
  if (items.length === 0) {
    const close = arr.offset + arr.length - 1;
    const closeIndent = lead(arr.offset);
    const ind = closeIndent + unit;
    return { offset: arr.offset + 1, length: close - arr.offset - 1, replacement: "\n" + ind + serialize(value, ind, unit) + "\n" + closeIndent };
  }
  if (index < items.length) {
    const c = items[index]!;
    if (onOwnLine(c)) {
      const ind = lead(c.offset);
      return { offset: lineStart(c.offset), length: 0, replacement: ind + serialize(value, ind, unit) + ",\n" };
    }
    return { offset: c.offset, length: 0, replacement: serialize(value, lead(c.offset), unit) + ", " };
  }
  const last = items[items.length - 1]!;
  const end = last.offset + last.length;
  if (onOwnLine(last)) {
    const ind = lead(last.offset);
    return { offset: end, length: 0, replacement: ",\n" + ind + serialize(value, ind, unit) };
  }
  return { offset: end, length: 0, replacement: ", " + serialize(value, lead(last.offset), unit) };
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/** Remove the node at path as a minimal text edit (modify() would reformat). */
function removeEdit(text: string, path: JsonPath): { offset: number; length: number; replacement?: string } | undefined {
  const tree = parseJsonDoc(text).tree;
  if (!tree) return undefined;
  const node = findNodeAtLocation(tree, path);
  if (!node || !node.parent) return undefined;
  const target = node.parent.type === "property" ? node.parent : node;
  const container = node.parent.type === "property" ? node.parent.parent! : node.parent;
  const items = container.children ?? [];
  const idx = items.indexOf(target);
  const start = target.offset;
  const end = target.offset + target.length;
  const isWs = (c: string | undefined) => c === " " || c === "\t" || c === "\r";
  const skipWsFwd = (i: number) => { while (isWs(text[i])) i++; return i; };
  // Next significant char after the item (skipping whitespace only; comments end the scan).
  const after = (i: number) => { let j = i; while (j < text.length && /\s/.test(text[j]!)) j++; return j; };
  const nextIdx = after(end);
  const hasComma = text[nextIdx] === ",";
  const lineStart = (i: number) => text.lastIndexOf("\n", i - 1) + 1;
  const ownLine = (s: number, e: number) =>
    /^[ \t]*$/.test(text.slice(lineStart(s), s)) && /^[ \t\r]*(\n|$)/.test(text.slice(e));

  if (items.length === 1) {
    // Sole item: drop it with its surrounding whitespace so "[]"/"{}" remains compact.
    let s = start, e = end;
    if (hasComma) e = nextIdx + 1;
    s = lineStart(s) === 0 || /^[ \t]*$/.test(text.slice(lineStart(s), s)) ? lineStart(s) : s;
    let ee = e;
    if (s === lineStart(start) && /^[ \t\r]*\n/.test(text.slice(ee))) ee = ee + text.slice(ee).indexOf("\n") + 1;
    return { offset: s, length: ee - s };
  }
  if (idx < items.length - 1) {
    // Not last: remove item and its comma; if the item sits on its own line remove the line.
    const e = hasComma ? nextIdx + 1 : end;
    if (ownLine(start, e)) {
      const s = lineStart(start);
      const nl = text.indexOf("\n", e);
      return { offset: s, length: nl + 1 - s };
    }
    // Same line as siblings: also swallow whitespace up to the next item.
    return { offset: start, length: skipWsFwd(e) - start };
  }
  // Last item: remove the preceding comma along with it.
  const prev = items[idx - 1]!;
  const prevEnd = prev.offset + prev.length;
  const commaIdx = after(prevEnd);
  if (ownLine(start, end)) {
    // Keep the previous item's line but strip its comma, remove this line.
    const s = lineStart(start);
    const nl = text.indexOf("\n", end);
    const lineEnd = nl < 0 ? text.length : nl + 1;
    // Two edits are needed; fold into one by rewriting the span prevEnd..lineEnd.
    const between = text.slice(prevEnd, s);
    const withoutComma = between.slice(0, commaIdx - prevEnd) + between.slice(commaIdx - prevEnd + 1);
    return { offset: prevEnd, length: lineEnd - prevEnd, replacement: withoutComma };
  }
  return { offset: commaIdx, length: end - commaIdx };
}

/** Minimal text edit that appends "key": value to the object node. */
function addPropEdit(text: string, obj: Node, key: string, value: JsonValue): { offset: number; length: number; replacement: string } {
  const unit = indentUnit(text);
  const items = obj.children ?? [];
  const lineStart = (i: number) => text.lastIndexOf("\n", i - 1) + 1;
  const lead = (i: number) => /^[ \t]*/.exec(text.slice(lineStart(i)))![0];
  const k = JSON.stringify(key) + ": ";
  if (items.length === 0) {
    const close = obj.offset + obj.length - 1;
    const closeIndent = lead(obj.offset);
    const ind = closeIndent + unit;
    return { offset: obj.offset + 1, length: close - obj.offset - 1, replacement: "\n" + ind + k + serialize(value, ind, unit) + "\n" + closeIndent };
  }
  const last = items[items.length - 1]!;
  const end = last.offset + last.length;
  if (/^[ \t]*$/.test(text.slice(lineStart(last.offset), last.offset))) {
    const ind = lead(last.offset);
    return { offset: end, length: 0, replacement: ",\n" + ind + k + serialize(value, ind, unit) };
  }
  return { offset: end, length: 0, replacement: ", " + k + serialize(value, lead(last.offset), unit) };
}

export function applyJsonEdits(text: string, edits: JsonEdit[]): EditResult {
  let cur = text;
  for (const e of edits) {
    const doc = parseJsonDoc(cur);
    if (doc.issues.some((i) => i.code === "json-syntax") || !doc.tree) return { ok: false, reason: "syntax error in file" };
    const tree = doc.tree;
    if (e.op === "set") {
      const node = findNodeAtLocation(tree, e.path);
      if (node && deepEqual(getNodeValue(node), e.value)) continue;
      // Find deepest existing ancestor; if it is an object, append the (nested) property minimally.
      let depth = e.path.length;
      let anc: Node | undefined;
      while (depth > 0 && !(anc = findNodeAtLocation(tree, e.path.slice(0, depth - 1)))) depth--;
      if (e.path.length > 0 && anc && anc.type === "object" && typeof e.path[depth - 1] === "string" && !node) {
        let v: JsonValue = e.value;
        for (let i = e.path.length - 1; i >= depth; i--) {
          if (typeof e.path[i] !== "string") return { ok: false, reason: `path not found: ${JSON.stringify(e.path)}` };
          v = { [e.path[i] as string]: v };
        }
        const r = addPropEdit(cur, anc, e.path[depth - 1] as string, v);
        cur = cur.slice(0, r.offset) + r.replacement + cur.slice(r.offset + r.length);
      } else {
        cur = applyEdits(cur, modify(cur, e.path, e.value, { formattingOptions: indentUnit(cur) === "\t" ? TABS : SPACES }));
      }
    } else if (e.op === "remove") {
      const node = findNodeAtLocation(tree, e.path);
      if (!node || e.path.length === 0) return { ok: false, reason: `path not found: ${JSON.stringify(e.path)}` };
      const r = removeEdit(cur, e.path);
      if (!r) return { ok: false, reason: `path not found: ${JSON.stringify(e.path)}` };
      cur = cur.slice(0, r.offset) + (r.replacement ?? "") + cur.slice(r.offset + r.length);
    } else {
      const node = e.path.length === 0 ? tree : findNodeAtLocation(tree, e.path);
      if (!node || node.type !== "array") return { ok: false, reason: `not an array: ${JSON.stringify(e.path)}` };
      const len = node.children?.length ?? 0;
      if (!Number.isInteger(e.index) || e.index < 0 || e.index > len)
        return { ok: false, reason: `index out of range: ${e.index} (length ${len})` };
      const r = insertEdit(cur, node, e.index, e.value);
      cur = cur.slice(0, r.offset) + r.replacement + cur.slice(r.offset + r.length);
    }
  }
  return { ok: true, text: cur, changed: cur !== text };
}
