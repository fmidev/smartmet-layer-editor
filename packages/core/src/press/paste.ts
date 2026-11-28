// Pasting layers copied from a press product (this one or another): names taken in the target get free ones (with
// the set keys of repeats inside following, renameEdits), and the layers move by an offset where they can.

import { applyJsonEdits } from "../jsondoc/edit.js";
import type { JsonValue } from "../types.js";
import { moveEdits } from "./edits.js";
import { findNode, pressTree, walk } from "./model.js";
import { renameEdits } from "./rename.js";

type Obj = { [k: string]: JsonValue };
const VIEW = "__paste_view";

/** The layers as they go into the target: free names, moved by offset (layers with no position stay). */
export function pasteLayers(target: JsonValue, layers: Obj[], offset: [number, number]): JsonValue[] {
  let doc: JsonValue = { views: [{ qid: VIEW, layers }] };
  const apply = (edits: Parameters<typeof applyJsonEdits>[1]) => {
    const r = applyJsonEdits(JSON.stringify(doc), edits);
    if (r.ok) doc = JSON.parse(r.text) as JsonValue;
  };
  const taken = new Set<string>();
  for (const n of walk(pressTree(target))) if (n.qid) taken.add(n.qid);
  // each pasted qid in order: one in the target, or one already used earlier in the paste, gets the next free name
  for (;;) {
    const nodes = [...walk(pressTree(doc))].filter((n) => n.qid !== undefined && n.qid !== VIEW);
    const earlier = new Set<string>();
    const clash = nodes.find((n) => { const bad = taken.has(n.qid!) || earlier.has(n.qid!); earlier.add(n.qid!); return bad; });
    if (!clash) break;
    const q = clash.qid!, names = new Set(nodes.map((n) => n.qid!));
    let i = 2;
    while (taken.has(`${q}_${i}`) || names.has(`${q}_${i}`)) i++;
    const to = `${q}_${i}`;
    // a name once in the paste: renamed with what names it inside (repeat sets); a repeated one: this layer only
    const r = nodes.filter((n) => n.qid === q).length === 1 ? renameEdits(doc, q, to) : undefined;
    if (r?.ok) apply(r.edits); else apply([{ op: "set", path: [...clash.path, "qid"], value: to }]);
  }
  if (offset[0] !== 0 || offset[1] !== 0) {
    const tops = (findNode(pressTree(doc), VIEW)?.children ?? []).map((n) => n.qid).filter((q): q is string => !!q);
    for (const q of tops) {
      const r = moveEdits(doc, [q], offset[0], offset[1]);
      if (r.ok) apply(r.edits);
    }
  }
  const view = (doc as { views: { layers: JsonValue[] }[] }).views[0]!;
  return view.layers;
}
