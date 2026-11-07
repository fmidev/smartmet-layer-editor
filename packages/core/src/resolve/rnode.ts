import type { JsonValue, Origin } from "../types.js";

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

/**
 * Member names in jsoncpp order (objects are std::map<CZString>, i.e. byte-wise strcmp-like order).
 * Caveat: JS `<` compares UTF-16 code units, which matches UTF-8 byte order for all BMP characters
 * except that surrogate pairs (U+10000+) sort before U+E000..U+FFFF here but after them in UTF-8.
 */
export function sortedKeys(n: RObject): string[] {
  return [...n.entries.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
