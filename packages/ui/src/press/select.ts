// Selection rules of the press canvas (Illustrator-like) and the sanitising of the rendered page.

import { walkPress, type PressNode } from "@smartmet-layer-editor/core";

export type Tool = "select" | "direct";

/** qid → node of the product tree (only nodes with a qid can be picked on the page). */
export function qidIndex(tree: PressNode[]): Map<string, PressNode> {
  const m = new Map<string, PressNode>();
  for (const n of walkPress(tree)) if (n.qid !== undefined && !m.has(n.qid)) m.set(n.qid, n);
  return m;
}

/**
 * The node of a `data-qid` value: a `tags` entry or a pointgrid station (`<qid>/<index>`) is its layer, and a part
 * of a block or superblock (`<qid>.<part>`, nested `<qid>.<part>.<part>`) is the block, the nearest one written in
 * the product.
 */
export function nodeOfMark(index: Map<string, PressNode>, mark: string): PressNode | undefined {
  const exact = index.get(mark) ?? index.get(mark.replace(/\/\d+$/, ""));
  if (exact) return exact;
  const copy = copyNode(index, mark.replace(/\/\d+$/, ""));
  if (copy) return copy;
  for (let m = mark.replace(/\/\d+$/, ""), dot = m.lastIndexOf("."); dot > 0; m = m.slice(0, dot), dot = m.lastIndexOf(".")) {
    const n = index.get(m.slice(0, dot));
    if (n) return n;
  }
  return undefined;
}

const repeatOf = (n: PressNode): PressNode | undefined => { for (let p = n.parent; p; p = p.parent) if (p.kind === "repeat") return p; return undefined; };
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The inner layer of a repeat copy's mark: the server names copy i of an inner layer `<repeat qid>.<inner qid>.<i>`
 * (press-layers.md 8.9), a part of it `<repeat qid>.<inner qid>.<i>.<part>`, and the layers of a nested repeat by
 * the inner repeat's name: `<outer>.<inner>.<i>.<q>.<j>`.
 */
function copyNode(index: Map<string, PressNode>, mark: string): PressNode | undefined {
  for (let dot = mark.indexOf("."); dot > 0; dot = mark.indexOf(".", dot + 1)) {
    const r = index.get(mark.slice(0, dot));
    if (r?.kind !== "repeat") continue;
    const inner = inRepeat(index, r, mark.slice(dot + 1));
    if (inner) return inner;
  }
  return undefined;
}

/** The layer of repeat r that `<q>.<i>[.<rest>]` names; inside an inner repeat, its layer the rest names. */
function inRepeat(index: Map<string, PressNode>, r: PressNode, rest: string): PressNode | undefined {
  for (const m of rest.matchAll(/\.(\d+)(?=\.|$)/g)) {
    const inner = index.get(rest.slice(0, m.index));
    if (!inner || repeatOf(inner) !== r) continue;
    const after = rest.slice(m.index + m[0].length);
    if (inner.kind === "repeat" && after.startsWith(".")) {
      const deeper = inRepeat(index, inner, after.slice(1));
      if (deeper) return deeper;
    }
    return inner;
  }
  return undefined;
}

/**
 * The marks of all copies of a layer inside a repeat (`<repeat qid>.<qid>.<i>`, inside nested repeats
 * `<outer>.<inner>.<i>.<qid>.<j>`); undefined outside a repeat.
 */
export function copyMarkPattern(n: PressNode): RegExp | undefined {
  const chain: PressNode[] = [];
  for (let r = repeatOf(n); r; r = repeatOf(r)) chain.unshift(r);
  if (chain.length === 0 || n.qid === undefined || chain.some((r) => r.qid === undefined)) return undefined;
  const steps = [...chain.slice(1), n].map((x) => `\\.${escapeRe(x.qid!)}\\.\\d+`).join("");
  return new RegExp(`^${escapeRe(chain[0]!.qid!)}${steps}$`);
}

/**
 * The node a click hits, from the `data-qid` marks around the clicked element (nearest first). Inside a layer whose
 * inner layers come from another file (a live partial view), the click hits that layer: the marks inside belong to
 * the other file, and their qids may be unknown here or equal to qids of this product. Otherwise the nearest mark
 * of this product.
 */
export function hitOfMarks(index: Map<string, PressNode>, marks: string[]): PressNode | undefined {
  const nodes = marks.map((m) => nodeOfMark(index, m));
  for (let i = nodes.length - 1; i >= 0; i--) if (nodes[i]?.layersFrom !== undefined) return nodes[i];
  return nodes.find((n) => n !== undefined);
}

const ancestors = (n: PressNode): PressNode[] => { const a: PressNode[] = []; for (let p: PressNode | undefined = n; p; p = p.parent) a.push(p); return a; };

/** True when the node or one of its ancestors is in the set. */
export const within = (n: PressNode, set: ReadonlySet<PressNode>): boolean => ancestors(n).some((a) => set.has(a));

/**
 * What a click on a page element selects. Selection tool: the top-level item (the layer directly under a view), or
 * inside an isolated group the item directly under that group. Direct selection: the clicked layer itself.
 * Undefined: nothing selectable (locked, a view, or outside the isolated group).
 */
export function pickTarget(hit: PressNode, tool: Tool, isolation: PressNode | undefined, locked: ReadonlySet<PressNode>): PressNode | undefined {
  if (within(hit, locked)) return undefined;
  const chain = ancestors(hit); // hit … view
  if (isolation && !chain.includes(isolation)) return undefined;
  if (tool === "direct") return hit.kind === "view" ? undefined : hit;
  const top = isolation ?? chain[chain.length - 1];
  const i = chain.indexOf(top!);
  return i > 0 ? chain[i - 1] : undefined;
}

const DROP_ELEMENTS = new Set(["script", "foreignobject", "iframe", "object", "embed"]);

/** Parses the server's SVG and removes what could run code; an error text when it is not SVG. */
export function sanitizeSvg(text: string): SVGSVGElement | string {
  const doc = new DOMParser().parseFromString(text, "image/svg+xml");
  const root = doc.documentElement;
  if (root.nodeName.toLowerCase() !== "svg" || doc.getElementsByTagName("parsererror").length > 0) return "The server did not answer with an SVG page";
  const all = [root, ...Array.from(root.getElementsByTagName("*"))];
  for (const el of all) {
    if (DROP_ELEMENTS.has(el.localName.toLowerCase())) { el.remove(); continue; }
    for (const a of Array.from(el.attributes)) {
      const name = a.name.toLowerCase();
      if (name.startsWith("on")) el.removeAttribute(a.name);
      else if ((name === "href" || name === "xlink:href") && /^\s*javascript:/i.test(a.value)) el.removeAttribute(a.name);
    }
  }
  return root as unknown as SVGSVGElement;
}
