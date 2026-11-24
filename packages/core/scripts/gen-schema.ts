// Generates src/schema/layers.json from the SmartMet WMS plugin reference (docs/reference.md).
//   npm run gen-schema -w @smartmet-layer-editor/core
// The plugin directory is $WMS_PLUGIN_DIR (default: the dalipress worktree of ~/hub/brainstorm/plugins/wms while it exists, else the checkout). Run with Node's
// type stripping (no imports of local files here: node needs the .ts extension, tsc does not).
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
export interface SchemaFile {
  common: Record<string, SettingDoc>;
  layers: Record<string, { layerType: string; settings: Record<string, SettingDoc> }>;
  /** The structures of the "Structure definitions" section (Smoother, Isofilter, ...) by name. */
  types: Record<string, { name: string; settings: Record<string, SettingDoc> }>;
}

/** Sections (### headings) whose tables hold the settings every layer, view or product may have. */
const COMMON_SECTIONS = new Set(["Shared attributes", "Product level attributes", "Views", "Layers"]);
/** Identifier-like setting names. */
const NAME_RE = /^[A-Za-z_][\w.-]*$/;

const ENTITIES: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&amp;": "&", "&quot;": '"', "&nbsp;": " ", "&#39;": "'" };
const clean = (s: string): string =>
  s
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:lt|gt|amp|quot|nbsp|#39);/g, (e) => ENTITIES[e])
    .replace(/\s+/g, " ")
    .trim();

/** The cells of a table row line, or undefined when the line is not a row. */
function rowCells(line: string): string[] | undefined {
  const t = line.trim();
  if (t.startsWith("<tr><td")) {
    // lenient: some rows end with "|" or "./td>" instead of </td></tr>
    const body = t.replace(/<\/tr>\s*$/, "");
    return body
      .split(/<td[^>]*>/)
      .slice(1)
      .map((c) => clean(c.replace(/(?:<\/td>|\/td>|\|)\s*$/, "")));
  }
  if (t.startsWith("|")) {
    const parts = t.replace(/^\|/, "").replace(/\|\s*$/, "").split(/(?<!\\)\|/);
    const cells = parts.slice(0, 3).map((c) => clean(c.replace(/\\\|/g, "|")));
    if (parts.length > 3) cells.push(clean(parts.slice(3).join("|").replace(/\\\|/g, "|")));
    return cells;
  }
  return undefined;
}

const unitalic = (s: string) => s.replace(/^[_*]+|[_*]+$/g, "");
/** A cell written as code (`dataset`), as the markdown tables of newer sections do. */
const uncode = (s: string) => (/^`[^`]*`$/.test(s) ? s.slice(1, -1).trim() : s);

/**
 * Tables inside a layer section that describe a structure the layer holds, not the layer itself,
 * by the title above them (<pre><b>title</b></pre>).
 */
const SUB_TABLES: Record<string, string> = {
  "LabelConfig — common settings": "LabelConfig",
  "LabelConfig — simulated-annealing sub-object": "LabelConfig simulated_annealing",
  "OSMLayer FeatureSet": "FeatureSet",
  "FrameLayer scale": "FrameLayer scale",
  "WeatherObjectsLayer objects": "WeatherObjectsLayer objects",
};
/** Titles in layer sections that are neither the layer nor a structure: the rows stay the layer's. */
const NOT_SUB_TABLES = new Set(["Allowed priority values", "Product configuration file"]);

/** The heading of the section that defines the structures. */
const STRUCTURES_SECTION = "Structure definitions";
/** A structure's name from its heading ("Smoother structure") or its title ("LabelConfig (summary)"). */
const structName = (s: string) =>
  s
    .replace(/\s+structure\s*$/i, "")
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();

export function buildSchema(markdown: string): SchemaFile {
  const lines = markdown.split(/\r?\n/);
  // 1. layer type by heading name, from the layer_type value table (arrow | ArrowLayer ...)
  const typeOf = new Map<string, string>();
  for (const line of lines) {
    const m = /^<tr><td>([a-z_]+)<\/td><td>(\w+Layer)<\/td><\/tr>/.exec(line.trim());
    if (m) typeOf.set(m[2], m[1]);
  }

  const common: Record<string, SettingDoc> = {};
  const layers: SchemaFile["layers"] = {};
  const types: SchemaFile["types"] = {};
  let commonSection = false;
  // Inside "Structure definitions": its #### X structure subsections, and the ### X structure
  // sections some of them are written as.
  let structures = false;
  let struct: string | undefined;
  let target: Record<string, SettingDoc> | undefined;
  // the settings of the current layer section, to return to after a sub-table
  let layerTarget: Record<string, SettingDoc> | undefined;
  let fence = false;
  const structTarget = (name: string): Record<string, SettingDoc> => {
    types[name] ??= { name, settings: {} };
    return types[name].settings;
  };
  for (const line of lines) {
    if (/^\s*```/.test(line)) fence = !fence;
    if (fence) continue;
    const h = /^(#{2,6})\s+(.*?)\s*$/.exec(line);
    if (h) {
      const level = h[1].length;
      const title = h[2].replace(/`/g, "").trim();
      if (level <= 3) {
        if (level === 3 && title === STRUCTURES_SECTION) structures = true;
        else if (!(level === 3 && structures && /\sstructure$/i.test(title))) structures = false;
        struct = structures && title !== STRUCTURES_SECTION ? structName(title) : undefined;
        commonSection = level === 3 && COMMON_SECTIONS.has(title);
        target = commonSection ? common : undefined;
        layerTarget = undefined;
      } else if (structures) {
        struct = /\sstructure$/i.test(title) ? structName(title) : undefined;
        target = undefined;
      } else if (level === 4) {
        const lm = /^(\w+Layer)$/.exec(title);
        if (lm) {
          const type = typeOf.get(lm[1]) ?? lm[1].slice(0, -5).toLowerCase();
          layers[type] ??= { layerType: type, settings: {} };
          target = layers[type].settings;
          layerTarget = target;
        } else {
          target = commonSection ? common : undefined;
          layerTarget = undefined;
        }
      }
      continue;
    }
    const pre = /^<pre><b>(.*?)<\/b><\/pre>/.exec(line.trim());
    if (structures) {
      // <pre><b>Isofilter validate</b></pre> names the table that follows
      if (pre) struct = structName(clean(pre[1]));
      if (struct === undefined) continue;
    } else if (pre && layerTarget !== undefined) {
      const title = clean(pre[1]);
      if (Object.hasOwn(SUB_TABLES, title)) target = structTarget(SUB_TABLES[title]);
      else if (/^\w+Layer$/.test(title)) target = layerTarget;
      else if (!NOT_SUB_TABLES.has(title)) console.warn(`gen-schema: table title '${title}' in a layer section is not mapped (rows kept as layer settings)`);
      continue;
    } else if (target === undefined) continue;
    const cells = rowCells(line);
    if (cells === undefined || cells.length < 4) continue;
    const [name, type, def] = cells.slice(0, 3).map(uncode);
    const rest = cells.slice(3);
    if (!NAME_RE.test(name) || /^(type|value)$/i.test(type)) continue;
    if (structures) target = structTarget(struct!);
    if (target === undefined) continue;
    if (Object.hasOwn(target, name)) {
      if (target[name].doc !== rest.join(" ")) console.warn(`gen-schema: duplicate setting '${name}' with a different doc (first kept): ${line.trim().slice(0, 80)}`);
      continue;
    }
    const s: SettingDoc = { name, doc: rest.join(" ") };
    const ty = unitalic(type);
    if (ty !== "") s.type = type.startsWith("(") ? type : ty;
    if (def !== "") s.default = def;
    target[name] = s;
  }
  return { common, layers, types };
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v !== null && typeof v === "object")
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, x]) => [k, sortKeys(x)]),
    );
  return v;
}

/** The committed file's exact text: keys sorted (code point order), 2-space indent, final newline. */
export const serializeSchema = (s: SchemaFile): string => JSON.stringify(sortKeys(s), null, 2) + "\n";

export function referencePath(): string {
  // the press work of the plugin (dalipress worktree) while it exists, else the plugin checkout
  const plugin = path.join(os.homedir(), "hub/brainstorm/plugins/wms");
  const press = path.join(plugin, ".claude/worktrees/dalipress");
  const dir = process.env.WMS_PLUGIN_DIR ?? (fs.existsSync(path.join(press, "docs", "reference.md")) ? press : plugin);
  return path.join(dir, "docs/reference.md");
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ref = referencePath();
  const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/schema/layers.json");
  const schema = buildSchema(fs.readFileSync(ref, "utf8"));
  fs.writeFileSync(out, serializeSchema(schema));
  console.log(`${Object.keys(schema.layers).length} layer types, ${Object.keys(schema.common).length} common settings -> ${out}`);
}
