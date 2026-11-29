// SVG filter effects of WMS and Dali layers: `"filter": "url(#name?param=value)"` in a layer's attributes loads
// filters/<name> (the customer's, else resources/filters) with its $(param=default) placeholders filled in
// (wms/Plugin.cpp). The masks and clip paths a layer refers to by `"mask"` / `"clip-path": "url(#id)"` are
// <mask> and <clipPath> tags of the product.

import type { JsonValue } from "../types.js";

export interface FilterParam { name: string; default: string }

/** The $(name=default) placeholders of a filter file, once each in order of appearance. */
export function filterParams(text: string): FilterParam[] {
  const out: FilterParam[] = [];
  for (const m of text.matchAll(/\$\(([A-Za-z_]\w*)=([^)]*)\)/g)) if (!out.some((p) => p.name === m[1])) out.push({ name: m[1]!, default: m[2]! });
  return out;
}

/** url(#name?k=v&...) → name and arguments; undefined for anything else. */
export function parseFilterUrl(v: string): { name: string; args: Record<string, string> } | undefined {
  const m = /^\s*url\(#([^?)\s]+)(?:\?([^)]*))?\)\s*$/.exec(v);
  if (!m) return undefined;
  const args: Record<string, string> = {};
  for (const [k, val] of new URLSearchParams(m[2] ?? "")) args[k] = val;
  return { name: m[1]!, args };
}

/** The url(#...) of a filter with the arguments that differ from the defaults (in the order the filter names them). */
export function filterUrl(name: string, args: Record<string, string>, params: FilterParam[]): string {
  const known = params.map((p) => p.name);
  const keys = [...known, ...Object.keys(args).filter((k) => !known.includes(k)).sort()];
  const q = keys.filter((k) => args[k] !== undefined && args[k] !== "" && args[k] !== params.find((p) => p.name === k)?.default)
    .map((k) => `${k}=${encodeURIComponent(args[k]!)}`);
  return q.length ? `url(#${name}?${q.join("&")})` : `url(#${name})`;
}

/** The filters of the configurations, described (read from their files). */
const KNOWN: Record<string, string> = {
  alphadilation: "A black silhouette of the element grown by 3 px. In a mask it hides what lies under the element and a margin around it: the legend masks that blank the map under a legend.",
  halo: "A soft halo (white by default) around the element: keeps texts and symbols readable over the map. Parameters: radius of the halo, sdev of its blur, color.",
  shadow: "A soft drop shadow 3 px right and 5 px down.",
  shadow2: "A soft drop shadow 1 px right and 2 px down.",
  shadow3: "A soft drop shadow 2 px right and 4 px down.",
  highlightshadow: "A soft dark glow all round the element, without offset: lifts it from the background.",
  dropShadow: "A small sharp shadow 1 px right and down.",
  dropShadow2: "A small drop shadow (a variant of dropShadow).",
  whiteoutline: "A white 2 px outline round the element: readable over dark or busy backgrounds.",
  whiteoutline_thick: "A white 3 px outline round the element.",
  lightyellowoutline: "A light yellow 2 px outline round the element.",
  lightyellowoutline_thick: "A light yellow 3 px outline round the element.",
  grayscale: "Removes the colours: the element in shades of grey.",
  emboss: "A raised, lit relief look (light from the north-east).",
};

export interface CatalogueEffect { name: string; title: string; doc: string; params: string[]; text: string;
  /** text: for texts and labels (highlighting); line: for roads, railways and other lines of map layers */
  kind: "text" | "line" | "general" }

/** Common effects not in the configurations yet: choosing one adds its file to the customer's filters/. */
export const EFFECT_CATALOGUE: CatalogueEffect[] = ([
  // Text highlighting
  { kind: "text", name: "rectbackground", title: "Text box", doc: "A box of the background colour with a border behind the text (the WMS test configuration's filter): labels over busy maps.", params: ["border", "borderwidth", "background"],
    text: `<filter id="rectbackground" x="-10%" y="-30%" width="120%" height="160%">\n <feComponentTransfer in="SourceAlpha">\n  <feFuncA type="table" tableValues="1 1"/>\n </feComponentTransfer>\n <feGaussianBlur stdDeviation="1" result="blur"/>\n <feColorMatrix in="blur" type="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 10 -5" result="mask"/>\n <feMorphology operator="dilate" radius="5 5" result="dilated"/>\n <feFlood flood-color="$(border=black)" result="borderFlood"/>\n <feComposite in="borderFlood" in2="dilated" operator="in" result="borderRect"/>\n <feMorphology in="dilated" operator="erode" radius="$(borderwidth=1)" result="eroded"/>\n <feFlood flood-color="$(background=white)" result="backFlood"/>\n <feComposite in="backFlood" in2="eroded" operator="in" result="backRect"/>\n <feMerge>\n  <feMergeNode in="borderRect"/>\n  <feMergeNode in="backRect"/>\n  <feMergeNode in="SourceGraphic"/>\n </feMerge>\n</filter>\n` },
  { kind: "text", name: "highlighter", title: "Highlighter", doc: "A translucent marker band behind the lower part of the text, like a highlighter pen: draws the eye to a value or a name.", params: ["color", "opacity"],
    text: `<filter id="highlighter" x="-5%" y="-10%" width="110%" height="120%" primitiveUnits="objectBoundingBox">\n  <feFlood x="-0.03" y="0.45" width="1.06" height="0.6" flood-color="$(color=yellow)" flood-opacity="$(opacity=0.6)" result="band"/>\n  <feMerge>\n    <feMergeNode in="band"/>\n    <feMergeNode in="SourceGraphic"/>\n  </feMerge>\n</filter>\n` },
  { kind: "text", name: "textshadow", title: "Text shadow", doc: "A crisp shadow of the text's own shape, offset and coloured: readable white text over light areas.", params: ["dx", "dy", "color"],
    text: `<filter id="textshadow" x="-10%" y="-20%" width="130%" height="150%">\n  <feOffset in="SourceAlpha" dx="$(dx=1)" dy="$(dy=1)" result="offset"/>\n  <feFlood flood-color="$(color=black)"/>\n  <feComposite in2="offset" operator="in" result="shadow"/>\n  <feMerge>\n    <feMergeNode in="shadow"/>\n    <feMergeNode in="SourceGraphic"/>\n  </feMerge>\n</filter>\n` },
  { kind: "text", name: "doubleoutline", title: "Double outline", doc: "A light inner outline and a dark outer ring round the text: readable over both light and dark backgrounds.", params: ["outer", "inner"],
    text: `<filter id="doubleoutline" x="-10%" y="-20%" width="120%" height="140%">\n  <feMorphology in="SourceAlpha" operator="dilate" radius="3" result="wide"/>\n  <feFlood flood-color="$(outer=black)"/>\n  <feComposite in2="wide" operator="in" result="ring"/>\n  <feMorphology in="SourceAlpha" operator="dilate" radius="2" result="narrow"/>\n  <feFlood flood-color="$(inner=white)"/>\n  <feComposite in2="narrow" operator="in" result="fill"/>\n  <feMerge>\n    <feMergeNode in="ring"/>\n    <feMergeNode in="fill"/>\n    <feMergeNode in="SourceGraphic"/>\n  </feMerge>\n</filter>\n` },
  { kind: "text", name: "softhalo", title: "Soft halo", doc: "A wide, fading halo of any colour round the text: lifts labels off a busy map more gently than an outline.", params: ["color", "sdev"],
    text: `<filter id="softhalo" x="-20%" y="-40%" width="140%" height="180%">\n  <feMorphology in="SourceAlpha" operator="dilate" radius="1" result="grown"/>\n  <feGaussianBlur in="grown" stdDeviation="$(sdev=2.5)" result="blurred"/>\n  <feComponentTransfer in="blurred" result="strong"><feFuncA type="linear" slope="3"/></feComponentTransfer>\n  <feFlood flood-color="$(color=white)"/>\n  <feComposite in2="strong" operator="in" result="halo"/>\n  <feMerge>\n    <feMergeNode in="halo"/>\n    <feMergeNode in="SourceGraphic"/>\n  </feMerge>\n</filter>\n` },
  // Lines (roads, railways, rivers on a map layer)
  { kind: "line", name: "casing", title: "Road casing", doc: "A darker edge on both sides of the line (the line's own colour stays in the middle): roads that stand out from the map, as on road maps. Set the line's stroke and stroke-width as the road's colour and width.", params: ["color", "width"],
    text: `<filter id="casing" x="-5%" y="-5%" width="110%" height="110%">\n  <feMorphology in="SourceAlpha" operator="dilate" radius="$(width=1)" result="grown"/>\n  <feFlood flood-color="$(color=#555555)"/>\n  <feComposite in2="grown" operator="in" result="casing"/>\n  <feMerge>\n    <feMergeNode in="casing"/>\n    <feMergeNode in="SourceGraphic"/>\n  </feMerge>\n</filter>\n` },
  { kind: "line", name: "lineglow", title: "Line glow", doc: "A soft light glow along the lines: roads or borders that stay visible over dark fields such as heavy precipitation.", params: ["color", "sdev"],
    text: `<filter id="lineglow" x="-5%" y="-5%" width="110%" height="110%">\n  <feMorphology in="SourceAlpha" operator="dilate" radius="1" result="grown"/>\n  <feGaussianBlur in="grown" stdDeviation="$(sdev=1.5)" result="blurred"/>\n  <feFlood flood-color="$(color=white)"/>\n  <feComposite in2="blurred" operator="in" result="glow"/>\n  <feMerge>\n    <feMergeNode in="glow"/>\n    <feMergeNode in="SourceGraphic"/>\n  </feMerge>\n</filter>\n` },
  // General effects
  { kind: "general", name: "blur", title: "Blur", doc: "Softens the element: e.g. a background field under sharp contours.", params: ["sdev"],
    text: `<filter id="blur" x="-10%" y="-10%" width="120%" height="120%">\n  <feGaussianBlur stdDeviation="$(sdev=2)"/>\n</filter>\n` },
  { kind: "general", name: "glow", title: "Glow", doc: "A blurred coloured glow round the element: highlights warnings or extremes.", params: ["sdev", "color", "opacity"],
    text: `<filter id="glow" x="-20%" y="-20%" width="140%" height="140%">\n  <feGaussianBlur in="SourceAlpha" stdDeviation="$(sdev=3)" result="blurred"/>\n  <feFlood flood-color="$(color=yellow)" flood-opacity="$(opacity=0.8)"/>\n  <feComposite in2="blurred" operator="in" result="glow"/>\n  <feMerge>\n    <feMergeNode in="glow"/>\n    <feMergeNode in="SourceGraphic"/>\n  </feMerge>\n</filter>\n` },
  { kind: "general", name: "outline", title: "Outline", doc: "A sharp outline of any colour and width round the element (the white and yellow outlines with parameters).", params: ["radius", "color"],
    text: `<filter id="outline" x="-10%" y="-10%" width="120%" height="120%">\n  <feMorphology in="SourceAlpha" operator="dilate" radius="$(radius=2)" result="grown"/>\n  <feFlood flood-color="$(color=white)"/>\n  <feComposite in2="grown" operator="in" result="outline"/>\n  <feMerge>\n    <feMergeNode in="outline"/>\n    <feMergeNode in="SourceGraphic"/>\n  </feMerge>\n</filter>\n` },
  { kind: "general", name: "dropshadow", title: "Drop shadow", doc: "A shadow with its offset, blur and darkness as parameters (the fixed shadow, shadow2 and shadow3 in one).", params: ["dx", "dy", "sdev", "opacity"],
    text: `<filter id="dropshadow" x="-10%" y="-10%" width="130%" height="130%">\n  <feOffset in="SourceAlpha" dx="$(dx=2)" dy="$(dy=3)" result="offset"/>\n  <feGaussianBlur in="offset" stdDeviation="$(sdev=3)" result="blurred"/>\n  <feComponentTransfer in="blurred" result="shadow"><feFuncA type="linear" slope="$(opacity=0.6)"/></feComponentTransfer>\n  <feMerge>\n    <feMergeNode in="shadow"/>\n    <feMergeNode in="SourceGraphic"/>\n  </feMerge>\n</filter>\n` },
  { kind: "general", name: "innershadow", title: "Inner shadow", doc: "A shadow inside the element's edges: areas look sunken (e.g. lakes, low pressure).", params: ["sdev", "opacity"],
    text: `<filter id="innershadow">\n  <feComponentTransfer in="SourceAlpha" result="inverse"><feFuncA type="table" tableValues="1 0"/></feComponentTransfer>\n  <feGaussianBlur in="inverse" stdDeviation="$(sdev=3)" result="blurred"/>\n  <feComposite in="blurred" in2="SourceAlpha" operator="in" result="inner"/>\n  <feComponentTransfer in="inner" result="shadow"><feFuncA type="linear" slope="$(opacity=0.6)"/></feComponentTransfer>\n  <feMerge>\n    <feMergeNode in="SourceGraphic"/>\n    <feMergeNode in="shadow"/>\n  </feMerge>\n</filter>\n` },
  { kind: "general", name: "sepia", title: "Sepia", doc: "Warm brown tones: an old-map look for backgrounds.", params: [],
    text: `<filter id="sepia">\n  <feColorMatrix type="matrix" values="0.393 0.769 0.189 0 0, 0.349 0.686 0.168 0 0, 0.272 0.534 0.131 0 0, 0 0 0 1 0"/>\n</filter>\n` },
  { kind: "general", name: "invert", title: "Invert", doc: "Inverts the colours: e.g. a light background map for a dark theme.", params: [],
    text: `<filter id="invert">\n  <feComponentTransfer>\n    <feFuncR type="table" tableValues="1 0"/>\n    <feFuncG type="table" tableValues="1 0"/>\n    <feFuncB type="table" tableValues="1 0"/>\n  </feComponentTransfer>\n</filter>\n` },
  { kind: "general", name: "brightness", title: "Brightness and contrast", doc: "Lightens or darkens (brightness, 1 = unchanged) and stretches or flattens the tones (contrast, 1 = unchanged): fade a background, or make it stand out.", params: ["contrast", "brightness"],
    text: `<filter id="brightness">\n  <feComponentTransfer>\n    <feFuncR type="linear" slope="$(contrast=1)" intercept="0"/>\n    <feFuncG type="linear" slope="$(contrast=1)" intercept="0"/>\n    <feFuncB type="linear" slope="$(contrast=1)" intercept="0"/>\n  </feComponentTransfer>\n  <feComponentTransfer>\n    <feFuncR type="linear" slope="$(brightness=1)"/>\n    <feFuncG type="linear" slope="$(brightness=1)"/>\n    <feFuncB type="linear" slope="$(brightness=1)"/>\n  </feComponentTransfer>\n</filter>\n` },
  { kind: "general", name: "saturate", title: "Saturation", doc: "More or less colourful (saturation, 1 = unchanged, 0 = grey): mute a background so the weather stands out.", params: ["saturation"],
    text: `<filter id="saturate">\n  <feColorMatrix type="saturate" values="$(saturation=0.5)"/>\n</filter>\n` },
  { kind: "general", name: "sharpen", title: "Sharpen", doc: "Crisper edges of raster images (satellite, radar).", params: [],
    text: `<filter id="sharpen">\n  <feConvolveMatrix order="3" kernelMatrix="0 -1 0 -1 5 -1 0 -1 0" preserveAlpha="true"/>\n</filter>\n` },
  { kind: "general", name: "posterize", title: "Posterize", doc: "Fewer colour levels (levels per channel): a flat, printed look for raster images.", params: [],
    text: `<filter id="posterize">\n  <feComponentTransfer>\n    <feFuncR type="discrete" tableValues="0 0.25 0.5 0.75 1"/>\n    <feFuncG type="discrete" tableValues="0 0.25 0.5 0.75 1"/>\n    <feFuncB type="discrete" tableValues="0 0.25 0.5 0.75 1"/>\n  </feComponentTransfer>\n</filter>\n` },
  { kind: "general", name: "noise", title: "Texture", doc: "A faint paper-like texture over the element: e.g. land areas in print.", params: ["amount"],
    text: `<filter id="noise">\n  <feTurbulence type="fractalNoise" baseFrequency="0.8" numOctaves="2" result="noise"/>\n  <feColorMatrix in="noise" type="saturate" values="0" result="grey"/>\n  <feComponentTransfer in="grey" result="faint"><feFuncA type="linear" slope="$(amount=0.15)"/></feComponentTransfer>\n  <feComposite in="faint" in2="SourceGraphic" operator="in" result="texture"/>\n  <feMerge>\n    <feMergeNode in="SourceGraphic"/>\n    <feMergeNode in="texture"/>\n  </feMerge>\n</filter>\n` },
] as CatalogueEffect[]).map((e) => ({ ...e, params: filterParams(e.text).map((p) => p.name) })); // the parameters as the text names them

/** The description of a filter by name: a known one of the configurations, or a catalogue effect. */
export function effectDoc(name: string): string | undefined {
  return Object.hasOwn(KNOWN, name) ? KNOWN[name] : EFFECT_CATALOGUE.find((e) => e.name === name)?.doc;
}

/** The ids of the <mask> and <clipPath> tags of a product (its defs and its layers), sorted. */
export function defIds(root: JsonValue | null | undefined): { masks: string[]; clipPaths: string[] } {
  const masks = new Set<string>(), clipPaths = new Set<string>();
  const walk = (n: JsonValue | null | undefined): void => {
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (n === null || typeof n !== "object") return;
    const id = n.attributes !== null && typeof n.attributes === "object" && !Array.isArray(n.attributes) ? n.attributes.id : undefined;
    if (typeof id === "string") { if (n.tag === "mask") masks.add(id); else if (n.tag === "clipPath") clipPaths.add(id); }
    Object.values(n).forEach(walk);
  };
  walk(root);
  return { masks: [...masks].sort(), clipPaths: [...clipPaths].sort() };
}
