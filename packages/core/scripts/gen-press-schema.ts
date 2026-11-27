// Generates src/schema/press.json from the press layer reference of the WMS plugin (docs/press-layers.md).
//   npm run gen-press-schema -w @smartmet-layer-editor/core
// The plugin directory is $WMS_PLUGIN_DIR (default: the dalipress worktree of ~/hub/brainstorm/plugins/wms while it exists, else the checkout).
// Run with Node's type stripping (no imports of local files).
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export interface SettingDoc {
  name: string;
  type?: string;
  default?: string;
  doc: string;
}
type Settings = Record<string, SettingDoc>;
export interface PressSchemaFile {
  common: Settings;
  layers: Record<string, { layerType: string; settings: Settings }>;
  types: Record<string, { name: string; settings: Settings }>;
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const names = (cell: string): string[] => [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]!.trim());
const cells = (line: string): string[] =>
  line.trim().replace(/^\|/, "").replace(/\|\s*$/, "").split(/(?<!\\)\|/).map((c) => clean(c.replace(/\\\|/g, "|")));

/** Structures named in the headings, and which settings hold them (object, or [array] of them). */
const LINKS: Record<string, Record<string, string>> = {
  "layer:table": {
    locations: "[Press table locations]", times: "Press table times", geometry: "Press table geometry",
    row_header: "Press table header", column_header: "Press table header", stripes: "Press table stripes",
    grid: "Press table grid", cells: "[Press table cells]",
  },
  "type:Press table cells": {
    classes: "[Press table classes]", aggregate: "Press aggregate", format: "Press number format",
    symbols: "[AttributeSelection]", texts: "[Press table texts]", rotate: "Press table rotate",
  },
  "layer:pointgrid": { locations: "[Press pointgrid locations]", at: "Press pointgrid at", cells: "[Press table cells]" },
  "type:Press pointgrid locations": { place: "Press pointgrid place" },
  "layer:extreme": { at: "Press pointgrid at", aggregate: "Press aggregate", locations: "[Press table locations]", format: "Press number format", classes: "[Press table classes]" },
  "type:Press condition": { data: "Press condition data" },
  "layer:centres": { at: "Press pointgrid at" },
  "type:Press centres value": { format: "Press number format" },
  "layer:chart": { location: "Press chart location" },
  "type:Press chart series": { aggregate: "Press aggregate" },
  "type:Press condition data": { at: "Press pointgrid at", locations: "[Press table locations]" },
  "type:Press": { page: "Press page" },
  "layer:tag": { tags: "[Press tags entry]" },
  "layer:weathermap": { contours: "[Press weathermap contours]", towns: "[Press pointgrid locations]", items: "[Press table cells]", at: "Press pointgrid at" }, // times[]: {at, dx, dy} or an at object itself, not one structure
  "layer:group": { condition: "Press condition" },
  "layer:repeat": { grid: "Press repeat grid", copies: "[Press repeat copies]", times: "[Press repeat times]", condition: "Press condition" },
  "type:Press repeat times": { from: "Press repeat from" },
  common: { press: "Press", condition: "Press condition" },
};

/** Structures the reference describes as another one: a copy, and keys of the original only the copy accepts. */
const DERIVED: { name: string; from: string; move: string[] }[] = [
  // the table location row `fmisid` is chart only: any other layer throws on it
  { name: "Press chart location", from: "Press table locations", move: ["fmisid"] },
];

/** Filled while parsing: the structures the ### headings of a layer section name. */
const HEADING_LINKS: Record<string, Record<string, string>> = {};

/** The keys of the repeat structures (press-layers.md 8.9). */
function repeatProse(): { owner: string; doc: SettingDoc }[] {
  const zone: [string, string, string][] = [
    ["localtime", "string", "The zone of the hours: `utc` or `product` (default, `press.tz`). At the entry or in `from`, not both; all entries of a repeat use the same zone."],
    ["hour_tz", "string", "The zone of the hours as a zone name (as in `timetext`), instead of `localtime`."],
  ];
  const rows: [string, string, string, string][] = [
    ["Press repeat grid", "columns", "int", "Copy i is at column i % columns, row i / columns. At least 1; default the number of copies (one row)."],
    ["Press repeat grid", "dx", "number", "The step between columns (default 0)."],
    ["Press repeat grid", "dy", "number", "The step between rows (default 0)."],
    ["Press repeat copies", "x", "number", "The x offset of this copy from the origin of the repeat instead of its grid position."],
    ["Press repeat copies", "y", "number", "The y offset of this copy from the origin of the repeat instead of its grid position."],
    ["Press repeat copies", "set", "object", "Overrides of this copy: `\"<inner qid>.<dotted path>\": value`, applied after the time shift; the path must exist in the inner layer."],
    ["Press repeat times", "from", "object", "The first time of a stepped entry `{from: {day, hour}, every, count}`."],
    ["Press repeat times", "every", "int", "Hours between the times of a stepped entry (> 0)."],
    ["Press repeat times", "count", "int", "The number of times of a stepped entry (>= 1)."],
    ["Press repeat times", "days", "array", "The days of an entry `{days: [...], hour}`, in copy order."],
    ["Press repeat times", "day", "int", "The day of a single time `{day, hour}`, from the product day (default 0)."],
    ["Press repeat times", "hour", "int", "The hour 0-23 (default 12)."],
    ...zone.map(([k, t, d]) => ["Press repeat times", k, t, d] as [string, string, string, string]),
    ["Press repeat from", "day", "int", "The day of the first time (default 0)."],
    ["Press repeat from", "hour", "int", "The hour of the first time, 0-23 (default 12)."],
    ...zone.map(([k, t, d]) => ["Press repeat from", k, t, d] as [string, string, string, string]),
  ];
  return rows.map(([struct, name, type, doc]) => ({ owner: `type:${struct}`, doc: { name, type, doc } }));
}

/** Settings the reference describes in prose only. */
const PROSE: { owner: string; doc: SettingDoc; also?: string }[] = [
  { owner: "type:Press table cells", doc: { name: "format", type: "object", doc: "Number format of a number cell, see 9.3 (default: the page defaults, precision 0). Not accepted by a symbol cell." }, also: "In a time cell:" },
  { owner: "common", doc: { name: "press", type: "object", doc: "Press print settings; its presence makes the product a press product (press-layers.md §3)." } },
  { owner: "common", doc: { name: "condition", type: "object", doc: "Press condition: the layer or view is generated only when it holds (press-layers.md §9.6)." } },
  // 8.9 repeat: the grid, copies and times entries are described in prose and an entry table without a Key column
  ...repeatProse(),
];

/** The keys every block and superblock shares (press-layers.md 8.4), added to each of them after parsing. */
const BLOCK_COMMON = "type:Press block common";
const BLOCKS = ["weathermap", "superblock"];

/** The tables of section 8 (groups, blocks, superblocks and their customer files), by their ### heading. */
function section8(h3: string, nth: number): { owner: string } | undefined {
  if (/`group` layer/.test(h3)) return { owner: "layer:group" };
  if (/`repeat`/.test(h3)) return nth === 0 ? { owner: "layer:repeat" } : undefined;
  if (/Blocks and superblocks: common/.test(h3)) return { owner: BLOCK_COMMON };
  // 8.5: the block's keys, then one contours[] entry; 8.6: the instance, then the definition file
  if (/`weathermap`/.test(h3)) return nth === 0 ? { owner: "layer:weathermap" } : nth === 1 ? { owner: "type:Press weathermap contours" } : undefined;
  if (/`superblock`/.test(h3)) return nth === 0 ? { owner: "layer:superblock" } : nth === 1 ? { owner: "type:Press superblock definition" } : undefined;
  if (/Area presets/.test(h3)) return { owner: "type:Press area preset" };
  if (/Symbol-set mappings/.test(h3)) return { owner: "type:Press symbol mapping" };
  return undefined;
}

/** The struct or layer a table belongs to, from its headings and the paragraph before it. */
function target(h2: string, h3: string | undefined, h4: string | undefined, prev: string, nth = 0): { owner: string; prefix?: string } | undefined {
  if (/^## 8\. `tag` layer/.test(h2) && h3 && !/`tags`|`tag: "g"`/.test(h3)) return section8(h3, nth);
  // the masks of a pointgrid cell are keys of the cell
  if (/Layer `pointgrid`/.test(h2) && h3 && /Masks of a cell/.test(h3)) return { owner: "type:Press table cells" };
  if (/The `press` block/.test(h2)) return h3 && /`press\.page`/.test(h3) ? { owner: "type:Press page" } : h3 ? undefined : { owner: "type:Press" };
  const layer = /Layer `(\w+)`/.exec(h2)?.[1];
  if (layer) {
    if (/^`classes\[\]` entries/.test(prev)) return { owner: `type:Press ${layer} classes` };
    // #### `name[]` under a structure: the entries of that array setting
    if (h4 !== undefined && names(h4)[0]) return { owner: `type:Press ${layer} ${names(h4)[0]!.replace(/\[\]$/, "")}` };
    if (h3 === undefined || /Layer keys/.test(h3)) return { owner: `layer:${layer}` };
    const first = names(h3)[0]?.replace(/\[\]$/, "");
    if (!first) return undefined;
    const struct = first === "row_header" ? `Press ${layer} header` : `Press ${layer} ${first}`;
    // Every setting the heading names holds that structure (an array of it when its type says so).
    for (const n of names(h3)) (HEADING_LINKS[`layer:${layer}`] ??= {})[n.replace(/\[\]$/, "")] = struct;
    return { owner: `type:${struct}` };
  }
  if (/`tag` layer/.test(h2) && h3 && /`tags`/.test(h3)) return { owner: "layer:tag", prefix: "tags[]." };
  if (/Semantics/.test(h2) && h3) {
    if (/`aggregate`/.test(h3)) return { owner: "type:Press aggregate" };
    if (/Number formatting/.test(h3)) return { owner: "type:Press number format" };
    if (/Conditions/.test(h3)) {
      // The customer settings file (press.settings) under #### headings; `settings.variables.<name>` is a map of numbers.
      if (h4 === undefined) return { owner: "type:Press condition" };
      const sub = names(h4)[0];
      if (sub === "settings") return { owner: "type:Press settings file" };
      if (sub === "settings.switches.<name>") return { owner: "type:Press switch" };
      if (sub === "condition.data") return { owner: "type:Press condition data" };
      return undefined;
    }
  }
  return undefined;
}

export function buildPressSchema(markdown: string): PressSchemaFile {
  const out: PressSchemaFile = { common: {}, layers: {}, types: {} };
  const settingsOf = (owner: string): Settings => {
    if (owner === "common") return out.common;
    const [kind, name] = [owner.slice(0, owner.indexOf(":")), owner.slice(owner.indexOf(":") + 1)];
    if (kind === "layer") return (out.layers[name] ??= { layerType: name, settings: {} }).settings;
    return (out.types[name] ??= { name, settings: {} }).settings;
  };
  const lines = markdown.split(/\r?\n/);
  let h2 = "", h3: string | undefined, h4: string | undefined, prev = "", inCode = false, keyTables = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.startsWith("```")) { inCode = !inCode; continue; }
    if (inCode) continue;
    if (line.startsWith("## ")) { h2 = line; h3 = undefined; h4 = undefined; prev = ""; continue; }
    if (line.startsWith("### ")) { h3 = line; h4 = undefined; prev = ""; keyTables = 0; continue; }
    if (line.startsWith("#### ")) { h4 = line; prev = ""; continue; }
    if (!line.startsWith("|")) { if (line.trim() !== "") prev = line.trim(); continue; }
    // A table: header, separator, rows.
    const header = cells(line);
    const rows: string[][] = [];
    let j = i + 2;
    for (; j < lines.length && lines[j]!.startsWith("|"); j++) rows.push(cells(lines[j]!));
    i = j - 1;
    if (header[0] !== "Key") continue;
    const t = target(h2, h3, h4, prev, keyTables++);
    // A #### subsection describes one structure: its first table. Later tables belong to the ### section again.
    h4 = undefined;
    if (!t) continue;
    const hasDefault = header[2] === "Default";
    for (const r of rows) {
      const doc = clean((hasDefault ? r.slice(3) : r.slice(2)).filter((c) => c !== "").join(" — "));
      for (let n of names(r[0] ?? "")) {
        let owner = t.owner;
        if (t.prefix && n.startsWith(t.prefix)) { owner = "type:Press tags entry"; n = n.slice(t.prefix.length); }
        const s: SettingDoc = { name: n, doc };
        if (r[1]) s.type = r[1];
        if (hasDefault && r[2]) s.default = r[2].replace(/^`(.*)`$/, "$1");
        settingsOf(owner)[n] ??= s; // a key of several cell types: its first (general) description
      }
    }
    prev = "";
  }
  // A prose description comes first; a table row for the same key (e.g. the `format` of time cells) is appended.
  for (const p of PROSE) {
    const s = settingsOf(p.owner), had = s[p.doc.name];
    s[p.doc.name] = had ? { ...p.doc, type: `${p.doc.type} or ${had.type ?? "string"}`, doc: `${p.doc.doc} ${p.also ?? "Also:"} ${had.doc}` } : p.doc;
  }
  for (const d of DERIVED) {
    const from = settingsOf(`type:${d.from}`);
    Object.assign(settingsOf(`type:${d.name}`), from);
    for (const k of d.move) delete from[k];
  }
  for (const [owner, links] of Object.entries(HEADING_LINKS)) {
    const s = settingsOf(owner);
    for (const [name, struct] of Object.entries(links))
      if (s[name] && !/^Press /.test(s[name]!.type ?? "")) s[name] = { ...s[name]!, type: /array/i.test(s[name]!.type ?? "") ? `[${struct}]` : struct };
  }
  for (const [owner, links] of Object.entries(LINKS)) {
    const s = settingsOf(owner);
    // "object or string" (a key of several cell types): the link names the object form
    for (const [name, type] of Object.entries(links))
      if (s[name]) s[name] = { ...s[name]!, type: /^object or /.test(s[name]!.type ?? "") ? s[name]!.type!.replace(/^object/, type) : type };
  }
  // A row `a.b` is the key b of the object a: of the structure a holds, else of a new one named after a.
  // The common block keys (8.4) are keys of each block that does not describe them itself.
  const common = out.types[BLOCK_COMMON.slice(5)];
  if (common) {
    for (const b of BLOCKS) { const own = settingsOf(`layer:${b}`); for (const [k, d] of Object.entries(common.settings)) if (k !== "layers") own[k] ??= { ...d }; }
    delete out.types[BLOCK_COMMON.slice(5)];
  }
  const owners: [string, Record<string, { settings: Settings }>][] = [["layer", out.layers], ["type", out.types]];
  for (const [kind, map] of owners)
    for (const [name, entry] of Object.entries(map)) {
      const s = entry.settings;
      for (const key of Object.keys(s)) {
        const dot = key.indexOf("."), parent = dot > 0 ? s[key.slice(0, dot)] : undefined;
        // a table of the structure itself may name its keys `a.b` (12.7 `thin.dx`): the key b
        if (!parent && dot > 0 && kind === "type" && name.endsWith(` ${key.slice(0, dot)}`)) {
          const b = key.slice(dot + 1);
          s[b] = { ...s[key]!, name: b };
          delete s[key];
          continue;
        }
        if (!parent) continue;
        const a = key.slice(0, dot), b = key.slice(dot + 1);
        let struct = (parent.type ?? "").split(/\s+or\s+/).map((t) => t.replace(/^\[|\]$/g, "")).find((t) => /^Press /.test(t));
        if (!struct) {
          struct = `${kind === "layer" ? `Press ${name}` : name} ${a}`;
          s[a] = { ...parent, type: /\bobject\b/.test(parent.type ?? "") ? parent.type!.replace(/\bobject\b/, struct) : struct };
        }
        settingsOf(`type:${struct}`)[b] = { ...s[key]!, name: b };
        delete s[key];
      }
    }
  return out;
}

const sortKeys = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sortKeys) : v && typeof v === "object"
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys((v as Record<string, unknown>)[k])])) : v;

export function pressReferencePath(): string {
  // the press work of the plugin (dalipress worktree) while it exists, else the plugin checkout
  const plugin = path.join(os.homedir(), "hub/brainstorm/plugins/wms");
  const press = path.join(plugin, ".claude/worktrees/dalipress");
  const dir = process.env.WMS_PLUGIN_DIR ?? (fs.existsSync(path.join(press, "docs", "press-layers.md")) ? press : plugin);
  return path.join(dir, "docs/press-layers.md");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const md = fs.readFileSync(pressReferencePath(), "utf8");
  const outFile = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/schema/press.json");
  fs.writeFileSync(outFile, JSON.stringify(sortKeys(buildPressSchema(md)), null, 2) + "\n");
  console.log(`wrote ${outFile}`);
}
