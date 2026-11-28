// The data sources (producers) a press product names, and where: the product's default, layers, table cells and
// layer conditions, each by the nearest qid. With the server's list of producers with data, the editor says which
// layers lack data (a page that fails with "No data available for producer ...").

import type { JsonPath, JsonValue } from "../types.js";

export interface ProducerUse { qid?: string; role: "default" | "layer" | "cell" | "condition"; path: JsonPath }

/** The producers the product names, alphabetically, each with its uses in file order. */
export function producerUses(product: JsonValue | null | undefined): { producer: string; uses: ProducerUse[] }[] {
  const found = new Map<string, ProducerUse[]>();
  const walk = (v: JsonValue | undefined, path: JsonPath, qid: string | undefined) => {
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, [...path, i], qid)); return; }
    if (typeof v !== "object" || v === null) return;
    const here = typeof v.qid === "string" ? v.qid : qid;
    for (const [k, x] of Object.entries(v)) {
      if (k === "producer" && typeof x === "string" && x !== "" && !/^(ref|json):/.test(x)) {
        const role: ProducerUse["role"] = path.length === 0 ? "default" : path.includes("condition") ? "condition" : path[path.length - 2] === "cells" ? "cell" : "layer";
        const list = found.get(x) ?? [];
        list.push({ ...(here !== undefined && role !== "default" ? { qid: here } : {}), role, path: [...path, k] });
        found.set(x, list);
      } else if (k !== "refs") walk(x, [...path, k], here);
    }
  };
  walk(product ?? undefined, [], undefined);
  return [...found.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([producer, uses]) => ({ producer, uses }));
}
