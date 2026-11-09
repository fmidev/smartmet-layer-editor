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
const QID_IS_ID = new Set(["map", "grid", "frame", "wkt", "satellite", "fronts", "weather_objects"]);
// Not graticule: GraticuleLayer.cpp sets the group's attributes.id to the qid and then replaces the
// attributes, so the id is never written. A map layer with `styles` writes `<qid>1`, `<qid>2`… per
// feature (MapLayer.cpp generate_styled_map), not the bare qid.

/** isoband / isoline layers: their bands' paths get `<layer qid>.<band qid>`, or the band qid alone (IsobandLayer.cpp:542, IsolineLayer.cpp:750). */
const BANDS: Record<string, string> = { isoband: "isobands", isoline: "isolines" };

/**
 * An id the server writes, and the nodes it is made of (`id`, a qid, a layer qid and a band qid, or a
 * layer qid and the generator / autoqid). `numbered`: the ids are `id` followed by 1, 2, … (one per feature).
 */
export interface IriDef { id: string; parts: RNode[]; numbered?: true }

/** A set of written ids, numbered families included. */
export class IdSet {
  private readonly ids = new Set<string>();
  private readonly prefixes = new Set<string>();
  add(d: IriDef | string): void {
    if (typeof d === "string") this.ids.add(d);
    else if (d.numbered) this.prefixes.add(d.id);
    else this.ids.add(d.id);
  }
  has(id: string): boolean {
    if (this.ids.has(id)) return true;
    // the prefix may itself end in digits ("l2" + "3"): try every split before a non-zero digit
    for (let i = id.length - 1; i > 0; i--) if (/^[1-9][0-9]*$/.test(id.slice(i)) && this.prefixes.has(id.slice(0, i))) return true;
    return false;
  }
}

const str = (n: RNode | undefined) => (n?.kind === "scalar" && typeof n.value === "string" ? n.value : undefined);
const num = (n: RNode | undefined) => (n?.kind === "scalar" && typeof n.value === "number" ? n.value : undefined);

/**
 * generate_isoline_range (IsolineLayer.cpp): the isoline qids of an `isolines` object
 * `{startvalue, endvalue, interval, except?, qidprefix?}`: the pattern is autoqid, else
 * `<qidprefix>_{}`, else `isoline_{}`, formatted with each value from start by interval up to end,
 * skipping multiples of a non-zero `except`. Undefined where the server throws.
 */
function generatedIsolineQids(gen: RNode & { kind: "object" }, autoqid: string | undefined): string[] | undefined {
  const start = num(gen.entries.get("startvalue"));
  const end = num(gen.entries.get("endvalue"));
  const interval = num(gen.entries.get("interval"));
  if (start === undefined || end === undefined || interval === undefined) return undefined;
  if (start > end || !(interval > 0) || !Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(interval)) return undefined;
  if ((end - start) / interval > 10000) return undefined;
  const ex = gen.entries.get("except");
  const except = ex === undefined ? [] : ex.kind === "array" ? ex.items.map(num).filter((x): x is number => x !== undefined) : [num(ex) ?? 0];
  const prefix = str(gen.entries.get("qidprefix"));
  const pattern = autoqid ? autoqid : prefix ? `${prefix}_{}` : "isoline_{}";
  const out: string[] = [];
  try {
    for (let i = 0; ; i++) {
      const v = start + i * interval;
      if (v > end) break;
      if (except.some((e) => e !== 0 && v % e === 0)) continue;
      out.push(formatAutoValue(pattern, v).replaceAll(".", ","));
    }
  } catch {
    return undefined;
  }
  return out;
}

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
  if (type !== undefined && qid !== undefined && qid !== "" && QID_IS_ID.has(type)) {
    const styles = n.entries.get("styles");
    const styled = type === "map" && styles !== undefined && !(styles.kind === "scalar" && styles.value === null);
    emit(styled ? { id: qid, parts: [qidNode!], numbered: true } : { id: qid, parts: [qidNode!] });
  }
  const bandsKey = type === undefined ? undefined : BANDS[type];
  const bands = bandsKey === undefined ? undefined : n.entries.get(bandsKey);
  const autoqid = str(n.entries.get("autoqid"));
  if (type === "isoline" && bands?.kind === "object" && !skip?.(bands))
    for (const s of generatedIsolineQids(bands, autoqid) ?? [])
      emit(qid !== undefined && qid !== "" ? { id: `${qid}.${s}`, parts: [qidNode!, bands] } : { id: s, parts: [bands] });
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

/** The ids svgIris finds below n. */
export function svgIdSet(n: RNode, skip?: (n: RNode) => boolean): IdSet {
  const out = new IdSet();
  svgIris(n, (d) => out.add(d), skip);
  return out;
}
