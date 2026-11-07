import type { JsonPath, Origin } from "../types.js";
import type { RNode } from "../resolve/rnode.js";

export interface OutlineNode {
  kind: "view" | "layer";
  /** Path in the resolved tree (not the file the node came from; see `origin`). */
  path: JsonPath;
  layerType?: string;
  tag?: string;
  qid?: string;
  parameter?: string;
  origin: Origin;
  children: OutlineNode[];
}

const str = (n: RNode, key: string): string | undefined => {
  if (n.kind !== "object") return undefined;
  const v = n.entries.get(key);
  return v?.kind === "scalar" && typeof v.value === "string" ? v.value : undefined;
};

function outlineNode(n: RNode, kind: "view" | "layer", path: JsonPath): OutlineNode {
  const o: OutlineNode = { kind, path, origin: n.origin, children: layersOf(n, path) };
  const layerType = str(n, "layer_type");
  const tag = str(n, "tag");
  const qid = str(n, "qid");
  const parameter = str(n, "parameter");
  if (layerType !== undefined) o.layerType = layerType;
  if (tag !== undefined) o.tag = tag;
  if (qid !== undefined) o.qid = qid;
  if (parameter !== undefined) o.parameter = parameter;
  return o;
}

function layersOf(n: RNode, path: JsonPath): OutlineNode[] {
  if (n.kind !== "object") return [];
  const ls = n.entries.get("layers");
  if (ls?.kind !== "array") return [];
  return ls.items.map((l, i) => outlineNode(l, "layer", [...path, "layers", i]));
}

/** The views and layers of a resolved product, as a tree. */
export function productOutline(root: RNode): OutlineNode[] {
  if (root.kind !== "object") return [];
  const views = root.entries.get("views");
  if (views?.kind === "array") return views.items.map((v, i) => outlineNode(v, "view", ["views", i]));
  return layersOf(root, []);
}
