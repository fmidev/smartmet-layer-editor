// The layer tree of a press product as written in its file: views, their layers and the inner layers of groups.

import type { JsonPath, JsonValue } from "../types.js";
import { parseTranslate } from "./transform.js";

export interface PressNode {
  qid?: string;
  /** layer_type, else the tag name, else "view" / "layer" */
  kind: string;
  path: JsonPath;
  /** a container with inner layers: a `group` or `repeat` layer (press blocks design 2026-11-26) or a legacy `tag: "g"` */
  group: boolean;
  translate: [number, number];
  /** an include string ("json:...") in place of a layer: not editable here */
  include?: string;
  /** `layers` given as a reference ("ref:refs.x.layers", "json:..."): the inner layers come from another file */
  layersFrom?: string;
  children: PressNode[];
  parent?: PressNode;
}

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: JsonValue | undefined): string | undefined => (typeof v === "string" ? v : undefined);

function node(v: JsonValue, path: JsonPath, parent: PressNode | undefined, isView: boolean): PressNode {
  if (!isObj(v)) {
    const n: PressNode = { kind: "include", path, group: false, translate: [0, 0], children: [], ...(parent ? { parent } : {}) };
    if (typeof v === "string") n.include = v;
    return n;
  }
  const attrs = isObj(v.attributes) ? v.attributes : undefined;
  const qid = str(v.qid);
  const n: PressNode = {
    ...(qid !== undefined ? { qid } : {}),
    kind: isView ? "view" : str(v.layer_type) ?? str(v.tag) ?? "layer",
    path,
    group: !isView && (v.layer_type === "group" || v.layer_type === "repeat" || (v.tag === "g" && (v.layer_type === undefined || v.layer_type === "tag"))) && Array.isArray(v.layers),
    translate: parseTranslate(str(attrs?.transform)),
    ...(typeof v.layers === "string" ? { layersFrom: v.layers } : {}),
    children: [],
    ...(parent ? { parent } : {}),
  };
  if (Array.isArray(v.layers)) n.children = v.layers.map((c, i) => node(c, [...path, "layers", i], n, false));
  return n;
}

/** The views of a product with their layer trees. */
export function pressTree(product: JsonValue): PressNode[] {
  if (!isObj(product) || !Array.isArray(product.views)) return [];
  return product.views.map((v, i) => node(v, ["views", i], undefined, true));
}

export function* walk(nodes: PressNode[]): Generator<PressNode> {
  for (const n of nodes) { yield n; yield* walk(n.children); }
}

export function findNode(tree: PressNode[], qid: string): PressNode | undefined {
  for (const n of walk(tree)) if (n.qid === qid) return n;
  return undefined;
}

export const valueAt = (root: JsonValue, path: JsonPath): JsonValue | undefined =>
  path.reduce<JsonValue | undefined>((c, k) => (c === undefined || c === null || typeof c !== "object" ? undefined : (c as Record<string | number, JsonValue>)[k]), root);
