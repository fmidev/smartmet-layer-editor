import { createScanner, SyntaxKind } from "jsonc-parser";
import type { JsonPath, JsonValue } from "../types.js";
import type { JsonEdit } from "./edit.js";
import { parseJsonDoc } from "./parse.js";

function deepEqual(a: JsonValue, b: JsonValue): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && deepEqual((a as Record<string, JsonValue>)[k], (b as Record<string, JsonValue>)[k]));
}

const isObj = (v: JsonValue): v is { [k: string]: JsonValue } => typeof v === "object" && v !== null && !Array.isArray(v);

/** Indices (in a and b) of a longest common subsequence of deep-equal elements. */
function lcs(a: JsonValue[], b: JsonValue[]): Array<[number, number]> {
  const n = a.length;
  const m = b.length;
  const t: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) t[i]![j] = deepEqual(a[i]!, b[j]!) ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);
  const out: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (deepEqual(a[i]!, b[j]!)) out.push([i++, j++]);
    else if (t[i + 1]![j]! >= t[i]![j + 1]!) i++;
    else j++;
  }
  return out;
}

/** Fewest path-addressed edits that turn `before` into `after`, applicable in order. */
export function diffJson(before: JsonValue, after: JsonValue, path: JsonPath = []): JsonEdit[] {
  if (deepEqual(before, after)) return [];
  if (isObj(before) && isObj(after)) {
    const edits: JsonEdit[] = [];
    for (const k of Object.keys(before)) if (!Object.hasOwn(after, k)) edits.push({ op: "remove", path: [...path, k] });
    for (const k of Object.keys(after)) {
      if (Object.hasOwn(before, k)) edits.push(...diffJson(before[k]!, after[k]!, [...path, k]));
      else edits.push({ op: "set", path: [...path, k], value: after[k]! });
    }
    return edits;
  }
  if (Array.isArray(before) && Array.isArray(after)) {
    if (before.length === after.length) return before.flatMap((v, i) => diffJson(v, after[i]!, [...path, i]));
    const pairs = lcs(before, after);
    const keptB = new Set(pairs.map((p) => p[0]));
    const keptA = new Set(pairs.map((p) => p[1]));
    const edits: JsonEdit[] = [];
    for (let i = before.length - 1; i >= 0; i--) if (!keptB.has(i)) edits.push({ op: "remove", path: [...path, i] });
    for (let j = 0; j < after.length; j++) if (!keptA.has(j)) edits.push({ op: "insert", path, index: j, value: after[j]! });
    return edits; // kept elements are deep-equal, so there is nothing to recurse into
  }
  return [{ op: "set", path, value: after }];
}

function comments(text: string): string[] {
  const sc = createScanner(text, false);
  const out: string[] = [];
  for (let k = sc.scan(); k !== SyntaxKind.EOF; k = sc.scan())
    if (k === SyntaxKind.LineCommentTrivia || k === SyntaxKind.BlockCommentTrivia) out.push(text.slice(sc.getTokenOffset(), sc.getTokenOffset() + sc.getTokenLength()));
  return out;
}

export function editsFromCompact(
  fileText: string,
  editedCompact: string,
): { ok: true; edits: JsonEdit[] } | { ok: false; reason: string } {
  const edited = parseJsonDoc(editedCompact);
  const err = edited.issues.find((i) => i.code === "json-syntax");
  if (err || edited.value === undefined) return { ok: false, reason: err?.message ?? "JSON syntax error" };
  const orig = parseJsonDoc(fileText);
  const oerr = orig.issues.find((i) => i.code === "json-syntax");
  if (oerr || orig.value === undefined) return { ok: false, reason: oerr?.message ?? "the file does not parse" };
  const a = comments(fileText);
  const b = comments(editedCompact);
  if (a.length !== b.length || a.some((c, i) => c !== b[i])) return { ok: false, reason: "Comments can only be changed in the file itself" };
  return { ok: true, edits: diffJson(orig.value, edited.value) };
}
