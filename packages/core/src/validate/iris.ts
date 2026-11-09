// The SVG ids (IRIs) the server writes for a product, so that `url(#id)` and `#id` references can be
// matched against what the output document really defines.
import type { RNode } from "../resolve/rnode.js";
import { formatAuto, formatAutoValue } from "../scale/scale.js";

/**
 * Layer types whose `qid` becomes the id of the element they write:
 * MapLayer.cpp, GridLayer.cpp, FrameLayer.cpp, WKTLayer.cpp (`iri = qid`), SatelliteLayer.cpp
 * (requireId(qid)), GraticuleLayer.cpp (group id), WeatherFrontsLayer.cpp / WeatherObjectsLayer.cpp
 * (`attributes.id = qid`). Other layers do not write their qid as an id.
 */
const QID_IS_ID = new Set(["map", "grid", "frame", "wkt", "satellite", "graticule", "fronts", "weather_objects"]);

/** isoband / isoline layers: their bands' paths get `<layer qid>.<band qid>`, or the band qid alone (IsobandLayer.cpp:542, IsolineLayer.cpp:750). */
const BANDS: Record<string, string> = { isoband: "isobands", isoline: "isolines" };

/** An id the server writes, and the string nodes it is made of (`id`, a qid, or a layer qid and a band qid). */
export interface IriDef { id: string; parts: RNode[] }

const str = (n: RNode | undefined) => (n?.kind === "scalar" && typeof n.value === "string" ? n.value : undefined);
const num = (n: RNode | undefined) => (n?.kind === "scalar" && typeof n.value === "number" ? n.value : undefined);

/**
 * apply_autoqid (IsobandLayer.cpp / IsolineLayer.cpp): a band without qid gets the layer's `autoqid`
 * pattern formatted with its limits (isoband) or value (isoline); every band qid then has `.` → `,`.
 */
function bandQid(type: string, band: RNode & { kind: "object" }, autoqid: string | undefined): string | undefined {
  let q = str(band.entries.get("qid"));
  if ((q === undefined || q === "") && autoqid) {
    try {
      if (type === "isoband") q = formatAuto(autoqid, num(band.entries.get("lolimit")), num(band.entries.get("hilimit")));
      else {
        const v = num(band.entries.get("value"));
        if (v !== undefined) q = formatAutoValue(autoqid, v);
      }
    } catch {
      return undefined; // a bad pattern makes the server throw
    }
  }
  return q === undefined || q === "" ? undefined : q.replaceAll(".", ",");
}

/**
 * Every id the server writes for the nodes below `n` (n included): each string `id` member (an
 * `attributes.id`, State::requireId), the qid of the layer types in QID_IS_ID, and the band ids of
 * isoband / isoline layers. Bands without a qid get generated ids nothing can refer to. Nodes `skip`
 * accepts are not descended into.
 */
export function svgIris(n: RNode, emit: (d: IriDef) => void, skip?: (n: RNode) => boolean): void {
  if (skip?.(n)) return;
  if (n.kind === "array") {
    n.items.forEach((x) => svgIris(x, emit, skip));
    return;
  }
  if (n.kind !== "object") return;
  const type = str(n.entries.get("layer_type"));
  const qidNode = n.entries.get("qid");
  const qid = str(qidNode);
  if (type !== undefined && qid !== undefined && qid !== "" && QID_IS_ID.has(type)) emit({ id: qid, parts: [qidNode!] });
  const bandsKey = type === undefined ? undefined : BANDS[type];
  const bands = bandsKey === undefined ? undefined : n.entries.get(bandsKey);
  const autoqid = str(n.entries.get("autoqid"));
  if (bands?.kind === "array" && !skip?.(bands))
    for (const b of bands.items) {
      if (b.kind !== "object" || skip?.(b)) continue;
      const s = bandQid(type!, b, autoqid);
      if (s === undefined) continue;
      // the band's own qid node, or the layer's autoqid pattern
      const bq = b.entries.get("qid") ?? n.entries.get("autoqid")!;
      if (qid !== undefined && qid !== "") emit({ id: `${qid}.${s}`, parts: [qidNode!, bq] });
      else emit({ id: s, parts: [bq] });
    }
  for (const [k, v] of n.entries) {
    const s = str(v);
    if (k === "id" && s !== undefined) emit({ id: s, parts: [v] });
    else svgIris(v, emit, skip);
  }
}

/** The set of ids svgIris finds below n. */
export function svgIdSet(n: RNode, skip?: (n: RNode) => boolean): Set<string> {
  const out = new Set<string>();
  svgIris(n, (d) => out.add(d.id), skip);
  return out;
}
