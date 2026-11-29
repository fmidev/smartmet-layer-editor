// The effects of a WMS or Dali layer: an SVG filter (`"filter": "url(#name?param=value)"` in its attributes), stroked
// text (paint-order), a mask or clip path the product defines, and opacity. The filter menu lists the configuration's
// filter library and a catalogue of common effects; choosing a catalogue effect writes its filter file to the
// shared library (<root>/resources/filters/<name>.svg) in the same save.

import { useEffect, useMemo, useState } from "react";
import { currentLineStyle, defIds, EFFECT_CATALOGUE, LINE_STYLES, lineStyleEdits, effectDoc, filterUrl, parseFilterUrl, type FilterParam, type JsonEdit, type JsonPath, type JsonValue } from "@smartmet-layer-editor/core";
import type { FilterLibraryDto } from "@smartmet-layer-editor/server/dto";
import { api } from "../api";

type Obj = { [k: string]: JsonValue };
const isObj = (v: JsonValue | undefined): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Layer types that draw texts: stroked text is offered for them. */
export const TEXT_LAYERS = ["number", "time", "isolabel", "tag", "legend", "location", "text", "textblock", "timetext", "extreme", "table", "weathermap", "symbol"];

/** Layer types that draw lines from geometries: line styles are offered for them. */
export const LINE_LAYERS = ["map", "wkt", "postgis"];

export const PAINT_ORDER_CAVEAT = "Needs paint-order in the server's regular_attributes (wms.conf, svg-attributes.conf), else the server refuses the product, and EL9 or newer: on EL8 the stroke is drawn over the letters. Filters (halo, outline, text box) work everywhere.";
const STROKED: Obj = { "paint-order": "stroke", stroke: "white", "stroke-width": "3px", "stroke-linejoin": "round" };

export interface EffectsProps {
  product: string;
  layerType: string | undefined;
  attributes: JsonValue | undefined;
  /** the layer's path in the product file */
  path: JsonPath;
  /** the product (resolved) for its masks and clip paths */
  root: JsonValue | null | undefined;
  /** the product file's own tree: line styles insert a copy of the layer, so they need it (absent: no line styles) */
  fileRoot?: JsonValue | null | undefined;
  disabled: boolean;
  /** create: a new filter file written in the same save */
  onEdit: (edits: JsonEdit[], label: string, create: { file: string; text: string } | undefined) => void;
}

export function EffectsGroup({ product, layerType, attributes, path, root, fileRoot, disabled, onEdit }: EffectsProps) {
  const [lib, setLib] = useState<FilterLibraryDto>();
  useEffect(() => {
    let live = true;
    Promise.resolve().then(() => api<FilterLibraryDto>("/api/effects", { product })).then((d) => { if (live) setLib(d && Array.isArray(d.filters) ? d : { dir: "", filters: [] }); }, () => { if (live) setLib({ dir: "", filters: [] }); });
    return () => { live = false; };
  }, [product]);
  const attrs = isObj(attributes) ? attributes : {};
  const ids = useMemo(() => defIds(root), [root]);
  const apath = [...path, "attributes"];
  const setAttr = (key: string, v: JsonValue | undefined, label: string, create?: { file: string; text: string }) => {
    if (v === undefined) { if (Object.hasOwn(attrs, key)) onEdit([{ op: "remove", path: [...apath, key] }], `Remove ${key}`, undefined); return; }
    onEdit([isObj(attributes) ? { op: "set", path: [...apath, key], value: v } : { op: "set", path: apath, value: { [key]: v } }], label, create);
  };

  // The filter
  const current = typeof attrs.filter === "string" ? parseFilterUrl(attrs.filter) : undefined;
  const inLib = (n: string) => lib?.filters.find((f) => f.name === n);
  const catalogue = EFFECT_CATALOGUE.filter((e) => !inLib(e.name));
  const paramsOf = (n: string): FilterParam[] => inLib(n)?.params ?? (() => {
    const e = EFFECT_CATALOGUE.find((x) => x.name === n);
    return e ? e.params.map((p) => ({ name: p, default: /\$\(\w+=([^)]*)\)/.exec(e.text.slice(e.text.indexOf(`$(${p}=`)))?.[1] ?? "" })) : [];
  })();
  const choose = (name: string) => {
    if (name === "") { setAttr("filter", undefined, "Remove filter"); return; }
    const e = inLib(name) ? undefined : EFFECT_CATALOGUE.find((x) => x.name === name);
    setAttr("filter", `url(#${name})`, "Set filter", e && lib ? { file: `${lib.dir}/${name}.svg`, text: e.text } : undefined);
  };
  const setParam = (p: string, v: string) => {
    if (!current) return;
    const url = filterUrl(current.name, { ...current.args, [p]: v.trim() }, paramsOf(current.name));
    if (url !== attrs.filter) setAttr("filter", url, "Set filter");
  };
  const option = (n: string, title?: string) => <option key={n} value={n} title={effectDoc(n) ?? "A filter of the configuration"}>{title ?? n}</option>;
  const kinds: [string, "text" | "line" | "general"][] = [["Text highlighting (adds the filter)", "text"], ["Lines: roads, railways (adds the filter)", "line"], ["Other effects (adds the filter)", "general"]];
  const doc = current ? effectDoc(current.name) : undefined;

  // Stroked text
  const stroked = attrs["paint-order"] === "stroke";
  const toggleStroke = (on: boolean) => {
    if (on) onEdit([{ op: "set", path: apath, value: { ...attrs, ...STROKED } }], "Stroked text", undefined);
    else onEdit(["paint-order", "stroke", "stroke-width", "stroke-linejoin"].filter((k) => Object.hasOwn(attrs, k)).map((k) => ({ op: "remove", path: [...apath, k] })), "Remove stroked text", undefined);
  };
  const isText = layerType !== undefined && TEXT_LAYERS.includes(layerType);

  // Line styles (roads, railways, ...)
  const isLine = layerType !== undefined && LINE_LAYERS.includes(layerType) && fileRoot !== undefined && fileRoot !== null;
  const lineNow = isLine ? currentLineStyle(fileRoot, path) : undefined;
  const lineDoc = LINE_STYLES.find((x) => x.name === lineNow)?.doc;
  const chooseLine = (name: string) => {
    if (!isLine) return;
    const r = lineStyleEdits(fileRoot, path, name);
    if (r.ok) onEdit(r.edits, name === "" ? "Clear line style" : `Line style: ${LINE_STYLES.find((x) => x.name === name)!.title}`, undefined);
  };

  const refMenu = (key: "mask" | "clip-path", list: string[], what: string) => {
    const v = typeof attrs[key] === "string" ? attrs[key] as string : "";
    const opts = [...list.map((id) => `url(#${id})`), ...(v && !list.some((id) => `url(#${id})` === v) ? [v] : [])];
    return (
      <>
        <dt><label htmlFor={`fx-${key}`} title={`${what}: url(#id) of a <${key === "mask" ? "mask" : "clipPath"}> the product defines`}>{key}</label></dt>
        <dd>
          <select id={`fx-${key}`} disabled={disabled} value={v} onChange={(e) => setAttr(key, e.target.value || undefined, `Set ${key}`)}>
            <option value="">(none)</option>
            {opts.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
          {list.length === 0 && <span className="note enum-doc">The product defines no {key === "mask" ? "masks" : "clip paths"} (a mask or clipPath tag with an id).</span>}
        </dd>
      </>
    );
  };

  return (
    <dl className="press-fields">
      <dt><label htmlFor="fx-filter" title="An SVG filter effect: url(#name) of a filter of the configuration's filters/">filter</label></dt>
      <dd>
        <select id="fx-filter" disabled={disabled || !lib} value={current?.name ?? (typeof attrs.filter === "string" ? attrs.filter : "")} onChange={(e) => choose(e.target.value)}>
          <option value="">(none)</option>
          {current && !inLib(current.name) && !EFFECT_CATALOGUE.some((e) => e.name === current.name) && option(current.name, `${current.name} (not in the library)`)}
          {lib && lib.filters.length > 0 && <optgroup label="In the filter library">{lib.filters.map((f) => option(f.name))}</optgroup>}
          {kinds.map(([label, k]) => {
            const list = catalogue.filter((e) => e.kind === k);
            return list.length > 0 && <optgroup key={k} label={label}>{list.map((e) => option(e.name, e.title))}</optgroup>;
          })}
        </select>
        {doc && <span className="note enum-doc">{doc}</span>}
        {current && paramsOf(current.name).length > 0 && (
          <span className="fx-params">
            {paramsOf(current.name).map((p) => <ParamField key={p.name} name={p.name} placeholder={p.default} value={current.args[p.name] ?? ""} disabled={disabled} onSet={(v) => setParam(p.name, v)} />)}
          </span>
        )}
      </dd>
      {isText && <>
        <dt><label htmlFor="fx-stroke" title="A stroke round the letters drawn under them (paint-order: stroke)">stroked text</label></dt>
        <dd>
          <label><input id="fx-stroke" type="checkbox" disabled={disabled} checked={stroked} onChange={(e) => toggleStroke(e.target.checked)} /> Stroked text (paint-order)</label>
          <span className="note enum-doc warn-note">{PAINT_ORDER_CAVEAT}</span>
        </dd>
      </>}
      {isLine && <>
        <dt><label htmlFor="fx-line" title="Roads, railways, waters and borders drawn so the weather can be located: replaces the stroke and fill attributes; a cased style adds a copy of the layer under it (<qid>_under)">line style</label></dt>
        <dd>
          <select id="fx-line" disabled={disabled} value={lineNow ?? ""} onChange={(e) => chooseLine(e.target.value)}>
            <option value="">{lineNow === undefined ? "(own attributes)" : "(clear the line style)"}</option>
            {LINE_STYLES.map((x) => <option key={x.name} value={x.name} title={x.doc}>{x.title}</option>)}
          </select>
          {lineDoc && <span className="note enum-doc">{lineDoc}</span>}
        </dd>
      </>}
      {refMenu("mask", ids.masks, "Shows the layer only where the mask is white")}
      {refMenu("clip-path", ids.clipPaths, "Draws the layer only inside the clip path")}
    </dl>
  );
}

function ParamField({ name, placeholder, value, disabled, onSet }: { name: string; placeholder: string; value: string; disabled: boolean; onSet: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const id = `fx-param-${name}`;
  return (
    <label htmlFor={id} className="fx-param">{name}{" "}
      <input id={id} aria-label={name} size={8} disabled={disabled} value={text} placeholder={placeholder}
        onChange={(e) => setText(e.target.value)} onBlur={() => { if (text !== value) onSet(text); }} onKeyDown={(e) => { if (e.key === "Enter" && text !== value) onSet(text); }} />
    </label>
  );
}
