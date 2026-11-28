// The stacking order of press layers: later layers in a group's `layers` are drawn on top. Bringing items to the
// front or back, or one step forward or backward, as minimal remove and insert edits of that list.

import type { JsonEdit } from "../jsondoc/edit.js";
import type { JsonValue } from "../types.js";
import type { PressEditResult } from "./edits.js";
import { findNode, pressTree, valueAt } from "./model.js";

export type StackHow = "front" | "forward" | "backward" | "back";

/** Edits moving the items (of one group) in its layers, or why they cannot be moved. */
export function stackEdits(product: JsonValue, qids: string[], how: StackHow): PressEditResult {
  const tree = pressTree(product);
  const nodes = qids.map((q) => findNode(tree, q));
  const missing = qids.find((_, i) => !nodes[i]);
  if (missing !== undefined) return { ok: false, reason: `${missing} is not written in the product file` };
  if (nodes.some((n) => n!.kind === "view")) return { ok: false, reason: "Views are not arranged on the canvas" };
  const listPath = nodes[0]!.path.slice(0, -1);
  const key = JSON.stringify(listPath);
  if (nodes.some((n) => JSON.stringify(n!.path.slice(0, -1)) !== key)) return { ok: false, reason: "Arrange the items of one group at a time" };
  const list = valueAt(product, listPath);
  if (!Array.isArray(list)) return { ok: false, reason: "The layers are included from another file" };
  const chosen = new Set(nodes.map((n) => n!.path[n!.path.length - 1] as number));
  // the new order as old indices
  let order = list.map((_, i) => i);
  const sel = (i: number) => chosen.has(order[i]!);
  if (how === "front") order = [...order.filter((i) => !chosen.has(i)), ...order.filter((i) => chosen.has(i))];
  else if (how === "back") order = [...order.filter((i) => chosen.has(i)), ...order.filter((i) => !chosen.has(i))];
  else if (how === "forward") { for (let i = order.length - 2; i >= 0; i--) if (sel(i) && !sel(i + 1)) [order[i], order[i + 1]] = [order[i + 1]!, order[i]!]; }
  else for (let i = 1; i < order.length; i++) if (sel(i) && !sel(i - 1)) [order[i - 1], order[i]] = [order[i]!, order[i - 1]!];
  if (order.every((v, i) => v === i)) return { ok: true, edits: [] };
  // remove the chosen (last first), then insert each at its new place (first first)
  const edits: JsonEdit[] = [];
  for (const i of [...chosen].sort((a, b) => b - a)) edits.push({ op: "remove", path: [...listPath, i] });
  order.forEach((old, at) => { if (chosen.has(old)) edits.push({ op: "insert", path: listPath, index: at, value: list[old]! }); });
  return { ok: true, edits };
}
