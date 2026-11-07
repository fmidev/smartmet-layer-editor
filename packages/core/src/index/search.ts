import type { RootKind } from "../tree/tree.js";
import { compareBytes } from "../util/compare.js";

export type SearchField = "customer" | "path" | "layerName" | "file" | "qid" | "parameter" | "producer";

export interface SearchHit {
  kind: "customer" | "product" | "file";
  root: RootKind;
  customer: string;
  /** absolute path of the product file or the layer/resource file; absent for a customer */
  file?: string;
  label: string;
  field: SearchField;
  value: string;
}

const FIELD_ORDER: SearchField[] = ["customer", "path", "layerName", "file", "qid", "parameter", "producer"];

/**
 * Hits whose label + " " + value contain every whitespace-separated term (case-insensitive),
 * ranked: value equals the query, value starts with it, anything else; then by field order and
 * label in byte order.
 */
export function searchHits(hits: readonly SearchHit[], query: string, limit = 50): SearchHit[] {
  const terms = query.toLowerCase().split(/\s+/).filter((t) => t !== "");
  if (terms.length === 0) return [];
  const q = terms.join(" ");
  const matched: { hit: SearchHit; rank: number; field: number }[] = [];
  for (const hit of hits) {
    const value = hit.value.toLowerCase();
    const text = `${hit.label.toLowerCase()} ${value}`;
    if (!terms.every((t) => text.includes(t))) continue;
    matched.push({ hit, rank: value === q ? 0 : value.startsWith(q) ? 1 : 2, field: FIELD_ORDER.indexOf(hit.field) });
  }
  matched.sort((a, b) => a.rank - b.rank || a.field - b.field || compareBytes(a.hit.label, b.hit.label) || compareBytes(a.hit.value, b.hit.value));
  return matched.slice(0, limit).map((m) => m.hit);
}
