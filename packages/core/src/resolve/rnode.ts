import type { Node } from "jsonc-parser";
import type { JsonValue, Origin } from "../types.js";
import { compareBytes } from "../util/compare.js";

/** Origin-tracking JSON tree. Object entries keep file (insertion) order. */
export type RNode =
  | { kind: "object"; entries: Map<string, RNode>; origin: Origin }
  | { kind: "array"; items: RNode[]; origin: Origin }
  | { kind: "scalar"; value: null | boolean | number | string; origin: Origin };

export type RObject = RNode & { kind: "object" };

const copyOrigin = (o: Origin): Origin => ({ ...o, path: [...o.path] });

/** Build a tree; children get `origin.path` extended by their key or index. */
export function fromJson(v: JsonValue, origin: Origin): RNode {
  if (Array.isArray(v)) {
    return {
      kind: "array",
      items: v.map((x, i) => fromJson(x, { file: origin.file, path: [...origin.path, i] })),
      origin,
    };
  }
  if (v !== null && typeof v === "object") {
    const entries = new Map<string, RNode>();
    for (const [k, x] of Object.entries(v)) entries.set(k, fromJson(x, { file: origin.file, path: [...origin.path, k] }));
    return { kind: "object", entries, origin };
  }
  return { kind: "scalar", value: v, origin };
}

/**
 * Build a tree from a jsonc-parser tree (parseJsonDoc's `tree`): like fromJson of its value, and
 * every node's origin also gets the `offset` and `length` of its value in the text. A duplicated
 * key keeps its first position and its last value, as parsing resolves it.
 */
export function fromParsed(n: Node, origin: Origin): RNode {
  const o: Origin = { ...origin, offset: n.offset, length: n.length };
  const sub = (c: Node, k: string | number) => fromParsed(c, { file: origin.file, path: [...origin.path, k] });
  switch (n.type) {
    case "array":
      return { kind: "array", items: (n.children ?? []).map((c, i) => sub(c, i)), origin: o };
    case "object": {
      const entries = new Map<string, RNode>();
      for (const prop of n.children ?? []) {
        const [key, value] = prop.children ?? [];
        if (key !== undefined && value !== undefined) entries.set(key.value as string, sub(value, key.value as string));
      }
      return { kind: "object", entries, origin: o };
    }
    default:
      return { kind: "scalar", value: (n.value ?? null) as null | boolean | number | string, origin: o };
  }
}

export function toJson(n: RNode): JsonValue {
  switch (n.kind) {
    case "scalar":
      return n.value;
    case "array":
      return n.items.map(toJson);
    case "object": {
      const o: { [k: string]: JsonValue } = {};
      for (const [k, c] of n.entries) o[k] = toJson(c);
      return o;
    }
  }
}

/** Deep copy, origins included. */
export function cloneNode(n: RNode): RNode {
  switch (n.kind) {
    case "scalar":
      return { kind: "scalar", value: n.value, origin: copyOrigin(n.origin) };
    case "array":
      return { kind: "array", items: n.items.map(cloneNode), origin: copyOrigin(n.origin) };
    case "object": {
      const entries = new Map<string, RNode>();
      for (const [k, c] of n.entries) entries.set(k, cloneNode(c));
      return { kind: "object", entries, origin: copyOrigin(n.origin) };
    }
  }
}

/** Member names in jsoncpp order (objects are std::map<CZString>: UTF-8 byte order). */
export function sortedKeys(n: RObject): string[] {
  return [...n.entries.keys()].sort(compareBytes);
}
