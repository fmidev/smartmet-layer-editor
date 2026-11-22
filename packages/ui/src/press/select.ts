// Selection rules of the press canvas (Illustrator-like) and the sanitising of the rendered page.

import { walkPress, type PressNode } from "@smartmet-layer-editor/core";

export type Tool = "select" | "direct";

/** qid → node of the product tree (only nodes with a qid can be picked on the page). */
export function qidIndex(tree: PressNode[]): Map<string, PressNode> {
  const m = new Map<string, PressNode>();
  for (const n of walkPress(tree)) if (n.qid !== undefined && !m.has(n.qid)) m.set(n.qid, n);
  return m;
}

/** The node of a `data-qid` value; a `tags` entry (`<qid>/<index>`) is its layer. */
export const nodeOfMark = (index: Map<string, PressNode>, mark: string): PressNode | undefined =>
  index.get(mark) ?? index.get(mark.replace(/\/\d+$/, ""));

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
