// Schema-aware completion and hover docs for the JSON editor: member names of a layer object and of
// the structures its settings hold (smoother, filter, isobands[]...), from the plugin reference via
// core's layerSchema and structAt, and the names after "json:" (from /api/includes).
import type { Completion, CompletionContext, CompletionResult, CompletionSource } from "@codemirror/autocomplete";
import { layerSettings, settingDoc, structAt, type SettingDoc } from "@smartmet-layer-editor/core";
import type { IncludeCandidate } from "@smartmet-layer-editor/server/dto";

/** What is at a position of a JSON text: inside a string, which kind, and the layer_type of its object. */
export interface Spot {
  role: "key" | "value";
  /** Offset of the opening quote; the string's own text starts one later. */
  start: number;
  /** Offset just after the closing quote, or the text's end when unterminated. */
  end: number;
  terminated: boolean;
  /** The string's text up to `end` (without the quotes), raw. */
  text: string;
  /**
   * The `layer_type` string member of the enclosing layer object (whole object, also after the
   * position): the object the string is in, or the nearest one around it.
   */
  layerType?: string;
  /**
   * The path from that layer object to the object the string is in: [] in the layer itself,
   * ["smoother"], ["isobands", 2, "label"], ...
   */
  path?: (string | number)[];
  /** For a value: the member name it belongs to. */
  key?: string;
}

interface Frame {
  obj: boolean;
  expectKey: boolean;
  key?: string;
  layerType?: string;
  /** arrays: the index of the current item */
  index: number;
  /** the member name or array index of this object or array in its parent */
  step?: string | number;
}

/**
 * A tolerant scan of `text` (comments are skipped): the string containing `pos` (start < pos <= end),
 * or undefined. Works on partial documents, as typed.
 */
export function spotAt(text: string, pos: number): Spot | undefined {
  const stack: Frame[] = [];
  let found: { spot: Omit<Spot, "layerType" | "path">; frames: Frame[] } | undefined;
  const stepOf = (parent: Frame | undefined): string | number | undefined => (parent === undefined ? undefined : parent.obj ? parent.key : parent.index);
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const top = stack[stack.length - 1];
    if (c === "/" && text[i + 1] === "/") { while (i < text.length && text[i] !== "\n") i++; continue; }
    if (c === "/" && text[i + 1] === "*") { const e = text.indexOf("*/", i + 2); i = e < 0 ? text.length : e + 1; continue; }
    if (c === "{") stack.push({ obj: true, expectKey: true, index: 0, step: stepOf(top) });
    else if (c === "[") stack.push({ obj: false, expectKey: false, index: 0, step: stepOf(top) });
    else if (c === "}" || c === "]") stack.pop();
    else if (c === ",") { if (top?.obj) { top.expectKey = true; top.key = undefined; } else if (top) top.index++; }
    else if (c === ":") { if (top?.obj) top.expectKey = false; }
    else if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"' && text[j] !== "\n") j += text[j] === "\\" ? 2 : 1;
      const terminated = text[j] === '"';
      const end = terminated ? j + 1 : Math.min(j, text.length);
      const raw = text.slice(i + 1, Math.min(terminated ? j : end, text.length));
      const isKey = !!top?.obj && top.expectKey;
      if (pos > i && pos <= (terminated ? j : end) && found === undefined)
        found = { spot: { role: isKey ? "key" : "value", start: i, end, terminated, text: raw, ...(!isKey && top?.key !== undefined ? { key: top.key } : {}) }, frames: [...stack] };
      if (top?.obj) {
        if (isKey) { top.key = raw; top.expectKey = false; }
        else if (top.key === "layer_type") top.layerType = raw;
      }
      i = terminated ? j : end - 1;
    }
  }
  if (!found) return undefined;
  // The frames keep filling in after the position (a layer_type that comes later), so the nearest
  // layer is found now. The path runs from that layer down to the string's object.
  const frames = found.frames;
  for (let k = frames.length - 1; k >= 0; k--) {
    const layerType = frames[k].layerType;
    if (layerType === undefined) continue;
    const steps = frames.slice(k + 1).map((f) => f.step);
    if (steps.some((s) => s === undefined)) break;
    return { ...found.spot, layerType, path: steps as (string | number)[] };
  }
  return { ...found.spot };
}

/** The documented members of the object at `path` below a layer of `layerType` (undefined: not known). */
function membersAt(layerType: string, path: readonly (string | number)[]): SettingDoc[] | undefined {
  if (path.length === 0) return memberOptions(layerType);
  const s = structAt(layerType, path);
  return s === undefined ? undefined : Object.values(s.settings);
}

/** Member names of a layer without a schema entry of their own. */
const STRUCTURAL: SettingDoc[] = [
  { name: "qid", doc: "Layer identifier, unique within the product." },
  { name: "tag", doc: "Name of a layer, for styles to refer to." },
  { name: "layers", doc: "Child layers (a group, or the layers of a view)." },
];

/** Names the member completion offers in an object of this layer type (undefined: unknown type). */
export function memberOptions(layerType: string): SettingDoc[] | undefined {
  const s = layerSettings(layerType);
  if (s === undefined) return undefined;
  const have = new Set(s.map((d) => d.name));
  return [...s, ...STRUCTURAL.filter((d) => !have.has(d.name))];
}

const info = (d: SettingDoc) => `${d.type ? `${d.type} ` : ""}${d.default ? `(default ${d.default})\n` : ""}${d.doc}`.trim();

/** Member-name completion at `pos` of `text`; undefined when not in a member name of a known layer type. */
export function completeMembers(text: string, pos: number): { from: number; to: number; options: Completion[] } | undefined {
  const spot = spotAt(text, pos);
  if (!spot || spot.role !== "key" || spot.layerType === undefined) return undefined;
  const names = membersAt(spot.layerType, spot.path ?? []);
  if (!names) return undefined;
  const from = spot.start + 1;
  const needsQuote = !spot.terminated;
  return {
    from,
    // the whole name is replaced, also what follows the cursor
    to: spot.terminated ? spot.end - 1 : spot.end,
    options: names.map((d) => ({
      label: d.name,
      ...(d.type ? { detail: d.type } : {}),
      info: info(d),
      apply: needsQuote ? `${d.name}"` : d.name,
    })),
  };
}

/** The documentation of the member name at `pos` (a hover), with its text range. */
export function docAt(text: string, pos: number): { from: number; to: number; doc: SettingDoc } | undefined {
  const spot = spotAt(text, pos);
  if (!spot || spot.role !== "key" || spot.layerType === undefined) return undefined;
  const name = spot.text;
  const path = spot.path ?? [];
  const doc =
    path.length === 0
      ? settingDoc(spot.layerType, name) ?? STRUCTURAL.find((d) => d.name === name)
      : membersAt(spot.layerType, path)?.find((d) => d.name === name);
  return doc === undefined ? undefined : { from: spot.start + 1, to: spot.start + 1 + name.length, doc };
}

/** Plain text of a SettingDoc for a tooltip. */
export const docText = (d: SettingDoc): string => `${d.name}${d.type ? ` ${d.type}` : ""}${d.default ? ` (default ${d.default})` : ""}\n${d.doc}`;

/** The text after "json:" when `pos` is inside such a string value; `from` is where that text starts. */
export function includePrefix(text: string, pos: number): { from: number; to: number; prefix: string } | undefined {
  const spot = spotAt(text, pos);
  if (!spot || spot.role !== "value" || !spot.text.startsWith("json:")) return undefined;
  const from = spot.start + 1 + "json:".length;
  if (pos < from) return undefined;
  return { from, to: spot.terminated ? spot.end - 1 : spot.end, prefix: text.slice(from, pos) };
}

/** Include candidates as completions, in the order given (the server's lookup order). */
export function includeOptions(cands: IncludeCandidate[]): Completion[] {
  return cands.map((c, i) => ({
    label: c.name,
    detail: c.picked ? c.file : `${c.file} (shadowed)`,
    info: c.picked ? "The server loads this file" : "Not loaded: an earlier file with this name wins",
    boost: -i,
  }));
}

export interface CompletionDeps {
  /** Candidates for the text typed after "json:" (truncated: the list is cut off and must be refetched per prefix). */
  includes?: (prefix: string) => Promise<{ candidates: IncludeCandidate[]; truncated?: boolean }>;
}

/** The CodeMirror completion source: member names, and json: names when `includes` is given. */
export function schemaCompletion(deps: () => CompletionDeps | undefined): CompletionSource {
  return async (ctx: CompletionContext): Promise<CompletionResult | null> => {
    const d = deps();
    if (!d || ctx.state.readOnly) return null;
    const text = ctx.state.doc.toString();
    const m = completeMembers(text, ctx.pos);
    if (m) return { from: m.from, to: m.to, options: m.options, validFor: /^[\w.-]*$/ };
    const inc = includePrefix(text, ctx.pos);
    const fetch = d.includes;
    if (inc && fetch) {
      let r: Awaited<ReturnType<typeof fetch>>;
      try { r = await fetch(inc.prefix); } catch { return null; }
      if (ctx.aborted) return null;
      // The list holds every name that starts with the fetched prefix: typing on (or deleting back to it)
      // only filters it, so it is kept until the typed text no longer starts with that prefix.
      const fetched = inc.prefix;
      return { from: inc.from, to: inc.to, options: includeOptions(r.candidates),
        validFor: r.truncated ? () => false : (t: string) => t.startsWith(fetched) && !t.includes('"') };
    }
    return null;
  };
}
