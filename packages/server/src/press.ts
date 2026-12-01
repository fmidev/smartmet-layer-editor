// Press maintenance endpoints: the locations of a customer's press products (Dali products with a `press` block).

import { areaShape } from "./areaBounds.js";
import type { FastifyInstance } from "fastify";
import { groupLocations, listCustomers, listProducts, parseJsonDoc, symbolRefs, templateInfo, variableUses, type Checkout, type JsonValue } from "@smartmet-layer-editor/core";
import type { PressBlocksDto, PressLocationsDto, PressProductsDto, PressSymbolsDto, PressTemplatesDto, PressVariablesDto, SuperblockParameterDto } from "./dto.js";
import { toAbs, toRel } from "./paths.js";
import { sha256 } from "./write.js";

/** The customer's Dali products as parsed JSON objects with their hashes; onlyPress: only those with `press`. */
function readProducts(co: Checkout, customer: string, onlyPress: boolean): { file: string; hash: string; value: JsonValue }[] {
  const out: { file: string; hash: string; value: JsonValue }[] = [];
  for (const p of listProducts(co, "dali", customer)) {
    const bytes = co.fs.readBytes?.(p.file);
    if (bytes === undefined) continue;
    let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { continue; }
    const value = parseJsonDoc(text).value;
    if (value === null || value === undefined || typeof value !== "object" || Array.isArray(value)) continue;
    if (onlyPress && !("press" in value)) continue;
    out.push({ file: toRel(co, p.file), hash: sha256(bytes), value });
  }
  return out;
}

const SYMBOL_NAME = /^[\w.-]+(\/[\w.-]+)*$/;
const MAX_SYMBOL_BYTES = 1_000_000;

/** The symbol sets (directories with symbol files) of the customer and which products use each symbol. */
export function pressSymbols(co: Checkout, customer: string): PressSymbolsDto | undefined {
  if (!co.roots.includes("dali") || !listCustomers(co, "dali").includes(customer)) return undefined;
  const base = toAbs(co, `dali/customers/${customer}/symbols`);
  const sets = new Map<string, string[]>();
  const walk = (abs: string, rel: string, depth: number) => {
    if (depth > 6) return;
    for (const e of co.fs.list(abs)) {
      if (e.isSymlink || e.name.startsWith(".")) continue;
      const r = rel === "" ? e.name : `${rel}/${e.name}`;
      if (e.isDir) walk(`${abs}/${e.name}`, r, depth + 1);
      else { const l = sets.get(rel) ?? []; l.push(e.name); sets.set(rel, l); } // rel "": files directly under symbols/
    }
  };
  if (base !== undefined && co.fs.isDir(base)) walk(base, "", 0);
  // the symbols an image layer can show: a valid viewBox on the root element (press-layers.md, image symbol)
  const framed: string[] = [];
  for (const [set, names] of sets) for (const n of names) {
    const name = set === "" ? n : `${set}/${n}`;
    if (hasViewBox(pressSymbolText(co, customer, name))) framed.push(name);
  }
  const products = readProducts(co, customer, false);
  const uses: Record<string, string[]> = {};
  for (const p of products) for (const r of symbolRefs(p.value)) (uses[r.symbol] ??= []).includes(p.file) || uses[r.symbol]!.push(p.file);
  return {
    customer,
    products: products.map((p) => ({ file: p.file, hash: p.hash })),
    sets: [...sets.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([set, names]) => ({ set, names: names.sort() })),
    uses,
    framed: framed.sort(),
  };
}

/** Does the root element of the symbol text have a viewBox of 4 numbers with a positive width and height? */
export function hasViewBox(text: string | undefined): boolean {
  if (text === undefined) return false;
  const root = /^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*|<!DOCTYPE[^>]*>\s*)*<[\w:-]+(\s[^>]*)?>/.exec(text);
  const vb = root?.[1] ? /\sviewBox\s*=\s*["']([^"']*)["']/.exec(root[1]) : null;
  if (!vb) return false;
  const n = vb[1]!.trim().split(/[\s,]+/).map(Number);
  return n.length === 4 && n.every(Number.isFinite) && n[2]! > 0 && n[3]! > 0;
}

/** The text of one symbol file, or undefined. */
export function pressSymbolText(co: Checkout, customer: string, name: string): string | undefined {
  if (!SYMBOL_NAME.test(name) || name.split("/").includes("..")) return undefined;
  const abs = toAbs(co, `dali/customers/${customer}/symbols/${name}`);
  const bytes = abs === undefined ? undefined : co.fs.readBytes?.(abs);
  if (bytes === undefined || bytes.length > MAX_SYMBOL_BYTES) return undefined;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return undefined; }
}

export function pressLocations(co: Checkout, customer: string): PressLocationsDto | undefined {
  if (!co.roots.includes("dali") || !listCustomers(co, "dali").includes(customer)) return undefined;
  const products = readProducts(co, customer, true);
  return { customer, products: products.map((p) => ({ file: p.file, hash: p.hash })), groups: groupLocations(products) };
}

/** The press products of the customer (files with a `press` block) with their folder, title and page size, by name. */
export function pressProducts(co: Checkout, customer: string): PressProductsDto | undefined {
  if (!co.roots.includes("dali") || !listCustomers(co, "dali").includes(customer)) return undefined;
  const isObj = (v: JsonValue | undefined): v is Record<string, JsonValue> => typeof v === "object" && v !== null && !Array.isArray(v);
  const products: PressProductsDto["products"] = [];
  for (const p of readProducts(co, customer, true)) {
    const v = p.value as Record<string, JsonValue>;
    const name = p.file.replace(/^dali\/customers\/[^/]+\/products\//, "").replace(/\.json$/, "");
    const slash = name.lastIndexOf("/");
    const page = isObj(v.press) && isObj(v.press.page) ? v.press.page : undefined;
    products.push({
      file: p.file, hash: p.hash, name, folder: slash < 0 ? "" : name.slice(0, slash),
      ...(typeof v.title === "string" ? { title: v.title } : {}),
      ...(page && typeof page.width === "number" && typeof page.height === "number" ? { page: { width: page.width, height: page.height, unit: typeof page.unit === "string" ? page.unit : "mm" } } : {}),
      ...(isObj(v.template) ? { template: true } : {}),
    });
  }
  products.sort((a, b) => a.name.localeCompare(b.name));
  return { customer, products };
}

/**
 * The templates of the customer: its press products with a `template` block, except copies made from a template
 * (`template.from`), which are products in their own right.
 */
export function pressTemplates(co: Checkout, customer: string): PressTemplatesDto | undefined {
  if (!co.roots.includes("dali") || !listCustomers(co, "dali").includes(customer)) return undefined;
  const templates: PressTemplatesDto["templates"] = [];
  for (const p of readProducts(co, customer, true)) {
    const t = templateInfo(p.value);
    const block = (p.value as Record<string, JsonValue>).template;
    if (!t || (block !== null && typeof block === "object" && !Array.isArray(block) && block.from !== undefined)) continue;
    const name = p.file.replace(/^dali\/customers\/[^/]+\/products\//, "").replace(/\.json$/, "");
    templates.push({ file: p.file, hash: p.hash, name, ...(t.title !== undefined ? { title: t.title } : {}), ...(t.description !== undefined ? { description: t.description } : {}), fieldCount: t.fieldCount });
  }
  templates.sort((a, b) => (a.title ?? a.name).localeCompare(b.title ?? b.name));
  return { customer, templates };
}

/**
 * Where the customer-local files of the press blocks are, relative to the customer directory (press blocks design
 * 2026-11-26, confirmed by the WMS side): a block names an area or a superblock by its bare name and a symbol set by
 * its path; isobands and mask shapes are Dali include strings ("json:isobands/<name>.json", "json:shapes/<name>.json"),
 * resolved in the customer's then the shared layers/.
 */
/** The customer stylesheet (in layers/) the table form uses for stripes and grid lines. */
export const PRESS_TABLE_CSS = "table.css";

export const PRESS_BLOCK_DIRS = { areas: "areas", superblocks: "superblocks", symbols: "symbols", mapping: "mapping.json", isobands: "layers/isobands", shapes: "layers/shapes" };

const PARAM_TYPES = new Set(["int", "number", "string", "bool", "object"]);

/** A JSON file of the checkout as an object, or why not. */
function readObject(co: Checkout, rel: string): { value: Record<string, JsonValue>; hash: string } | { problem: string } {
  const abs = toAbs(co, rel);
  const bytes = abs === undefined ? undefined : co.fs.readBytes?.(abs);
  if (bytes === undefined) return { problem: "cannot be read" };
  if (bytes.length > MAX_SYMBOL_BYTES) return { problem: "too large" };
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return { problem: "not UTF-8" }; }
  const v = parseJsonDoc(text).value;
  if (v === null || v === undefined || typeof v !== "object" || Array.isArray(v)) return { problem: "not a JSON object" };
  return { value: v as Record<string, JsonValue>, hash: sha256(bytes) };
}

/** The .json files directly in a directory of the checkout (sorted names without .json). */
function jsonNames(co: Checkout, relDir: string): string[] {
  const abs = toAbs(co, relDir);
  if (abs === undefined || !co.fs.isDir(abs)) return [];
  return co.fs.list(abs).filter((e) => !e.isDir && !e.isSymlink && !e.name.startsWith(".") && e.name.endsWith(".json")).map((e) => e.name.slice(0, -5)).sort();
}

/** A superblock parameter declaration, or why it is not one. */
function parameterOf(v: JsonValue | undefined): SuperblockParameterDto | string {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return "not an object";
  const t = v.type;
  if (typeof t !== "string" || !PARAM_TYPES.has(t)) return `type must be one of ${[...PARAM_TYPES].join(", ")}`;
  const out: SuperblockParameterDto = { type: t as SuperblockParameterDto["type"] };
  if (v.default !== undefined) out.default = v.default;
  if (typeof v.label === "string") out.label = v.label;
  if (Array.isArray(v.choices)) out.choices = v.choices;
  if (typeof v.min === "number") out.min = v.min;
  if (typeof v.max === "number") out.max = v.max;
  return out;
}

/** The area presets, symbol sets with mappings, isoband scales and superblock definitions a customer's blocks can name. */
export function pressBlocks(co: Checkout, customer: string): PressBlocksDto | undefined {
  if (!co.roots.includes("dali") || !listCustomers(co, "dali").includes(customer)) return undefined;
  const base = `dali/customers/${customer}`;
  // a file missing from the customer is looked up at the same path in the shared resources (WMS does the same)
  const bases = [base, "dali/resources"];
  const areaFiles = new Map<string, string>();
  for (const b of bases) for (const name of jsonNames(co, `${b}/${PRESS_BLOCK_DIRS.areas}`)) if (!areaFiles.has(name)) areaFiles.set(name, `${b}/${PRESS_BLOCK_DIRS.areas}/${name}.json`);
  const areas = [...areaFiles.keys()].sort().map((name) => {
    const file = areaFiles.get(name)!;
    const r = readObject(co, file);
    const problem = "problem" in r ? r.problem : r.value.projection === undefined || typeof r.value.projection !== "object" ? "has no projection" : undefined;
    const v = "problem" in r ? undefined : r.value;
    const grid = v && typeof v.grid === "object" && v.grid !== null && !Array.isArray(v.grid) ? v.grid as Record<string, unknown> : undefined;
    const cellM = typeof grid?.cell_m === "number" && grid.cell_m > 0 ? grid.cell_m : undefined;
    const proj = v && typeof v.projection === "object" && v.projection !== null && !Array.isArray(v.projection) ? v.projection as Record<string, unknown> : undefined;
    const crs = typeof proj?.bboxcrs === "string" ? proj.bboxcrs : typeof proj?.crs === "string" ? proj.crs : undefined;
    const geographic = crs !== undefined && /^(EPSG:4326|WGS84|CRS:84|EPSG:4258)$|\+proj=(longlat|latlong)/i.test(crs);
    const gridProducer = typeof grid?.producer === "string" && grid.producer !== "" ? grid.producer : undefined;
    const shape = proj && !problem ? areaShape(proj) : undefined;
    return { name, file, ...(problem ? { problem } : {}), ...(cellM !== undefined ? { cellM } : {}), ...(gridProducer !== undefined ? { gridProducer } : {}), ...(geographic ? { geographic: true } : {}),
      ...(shape ? { bounds: shape.bounds, aspect: shape.aspect } : {}), ...(proj && !problem ? { projection: proj as Record<string, JsonValue> } : {}) };
  });
  const symbolSets: PressBlocksDto["symbolSets"] = [];
  const walkSets = (b: string, abs: string, rel: string, depth: number) => {
    if (depth > 6) return;
    for (const e of co.fs.list(abs)) {
      if (e.isSymlink || e.name.startsWith(".")) continue;
      if (e.isDir) walkSets(b, `${abs}/${e.name}`, rel === "" ? e.name : `${rel}/${e.name}`, depth + 1);
      else if (e.name === PRESS_BLOCK_DIRS.mapping && rel !== "" && !symbolSets.some((x) => x.set === rel)) {
        const file = `${b}/${PRESS_BLOCK_DIRS.symbols}/${rel}/${e.name}`;
        const r = readObject(co, file);
        if ("problem" in r) symbolSets.push({ set: rel, file, problem: r.problem });
        else {
          const vals = r.value.values;
          const ok = vals !== null && typeof vals === "object" && !Array.isArray(vals);
          const values = ok ? Object.fromEntries(Object.entries(vals).filter((e): e is [string, string] => typeof e[1] === "string")) : {};
          symbolSets.push({ set: rel, file, ...(typeof r.value.parameter === "string" ? { parameter: r.value.parameter } : {}),
            ...(ok ? { values } : { problem: "has no values" }),
            ...(typeof r.value.scale === "number" && r.value.scale > 0 ? { scale: r.value.scale } : {}) });
        }
      }
    }
  };
  for (const b of bases) {
    const symAbs = toAbs(co, `${b}/${PRESS_BLOCK_DIRS.symbols}`);
    if (symAbs !== undefined && co.fs.isDir(symAbs)) walkSets(b, symAbs, "", 0);
  }
  symbolSets.sort((a, b) => a.set.localeCompare(b.set));
  // Dali includes resolved in the customer's layers, then the shared resources (the customer's first)
  const includes = (sub: "isobands" | "shapes") => {
    const out: { name: string; value: string; file: string; css?: string }[] = [];
    for (const dir of bases.map((b) => `${b}/${PRESS_BLOCK_DIRS[sub]}`))
      for (const name of jsonNames(co, dir)) if (!out.some((i) => i.name === name)) {
        // an isoband scale's classes are coloured by the stylesheet of the same name beside it (Dali convention)
        const cssAbs = sub === "isobands" ? toAbs(co, `${dir}/${name}.css`) : undefined;
        const css = cssAbs !== undefined && co.fs.readBytes?.(cssAbs) !== undefined ? { css: `${sub}/${name}.css` } : {};
        out.push({ name, value: `json:${sub}/${name}.json`, file: `${dir}/${name}.json`, ...css });
      }
    return out;
  };
  const isobands = includes("isobands");
  const shapes = includes("shapes");
  // definitions in subdirectories are named by their path ("local_paper/block1")
  const defFiles = new Map<string, string>();
  const walkDefs = (b: string, rel: string, depth: number) => {
    const dir = `${b}/${PRESS_BLOCK_DIRS.superblocks}${rel ? `/${rel}` : ""}`;
    const abs = toAbs(co, dir);
    if (abs === undefined || !co.fs.isDir(abs) || depth > 6) return;
    for (const n of jsonNames(co, dir)) { const name = rel ? `${rel}/${n}` : n; if (!defFiles.has(name)) defFiles.set(name, `${dir}/${n}.json`); }
    for (const e of co.fs.list(abs)) if (e.isDir && !e.isSymlink && !e.name.startsWith(".")) walkDefs(b, rel ? `${rel}/${e.name}` : e.name, depth + 1);
  };
  for (const b of bases) walkDefs(b, "", 0);
  const defNames = [...defFiles.keys()].sort((a, b) => Number(a.includes("/")) - Number(b.includes("/")) || a.localeCompare(b));
  const superblocks = defNames.map((name): PressBlocksDto["superblocks"][number] => {
    const file = defFiles.get(name)!;
    const r = readObject(co, file);
    if ("problem" in r) return { name, file, hash: "", parameters: {}, problem: r.problem };
    const d = r.value;
    const parameters: Record<string, SuperblockParameterDto> = {};
    const problems: string[] = [];
    if (d.parameters !== undefined && (d.parameters === null || typeof d.parameters !== "object" || Array.isArray(d.parameters))) problems.push("parameters is not an object");
    else for (const [k, p] of Object.entries((d.parameters ?? {}) as Record<string, JsonValue>)) {
      const q = parameterOf(p);
      if (typeof q === "string") problems.push(`parameter ${k}: ${q}`); else parameters[k] = q;
    }
    if (!Array.isArray(d.layers)) problems.push("has no layers");
    return {
      name, file, hash: r.hash, parameters,
      ...(typeof d.title === "string" ? { title: d.title } : {}),
      ...(typeof d.description === "string" ? { description: d.description } : {}),
      ...(typeof d.width === "number" ? { width: d.width } : {}),
      ...(typeof d.height === "number" ? { height: d.height } : {}),
      ...(problems.length ? { problem: problems.join("; ") } : {}),
    };
  });
  // the stylesheet that gives a table's stripes and grid lines their look (a layer css is relative to layers/)
  const tableFile = `${base}/layers/${PRESS_TABLE_CSS}`;
  const tableAbs = toAbs(co, tableFile), layersAbs = toAbs(co, `${base}/layers`);
  const tableStylesheet = { value: PRESS_TABLE_CSS, file: tableFile, exists: tableAbs !== undefined && co.fs.readBytes?.(tableAbs) !== undefined,
    canCreate: layersAbs !== undefined && co.fs.isDir(layersAbs) };
  return { customer, areas, symbolSets, isobands, shapes, superblocks, tableStylesheet };
}

/**
 * What each settings variable separates in the customer's multisymbol mappings (mappings/**.json): the parameter
 * it bounds and the symbols just below and above it, merged per parameter over the mappings, in file order.
 */
export function pressVariables(co: Checkout, customer: string): PressVariablesDto | undefined {
  if (!co.roots.includes("dali") || !listCustomers(co, "dali").includes(customer)) return undefined;
  const files: string[] = [];
  const walk = (abs: string, depth: number) => {
    if (depth > 6) return;
    for (const e of co.fs.list(abs)) {
      if (e.isSymlink || e.name.startsWith(".")) continue;
      if (e.isDir) walk(`${abs}/${e.name}`, depth + 1);
      else if (e.name.endsWith(".json")) files.push(`${abs}/${e.name}`);
    }
  };
  const base = toAbs(co, `dali/customers/${customer}/mappings`);
  if (base !== undefined && co.fs.isDir(base)) walk(base, 0);
  const variables: PressVariablesDto["variables"] = {};
  for (const f of files.sort()) {
    const bytes = co.fs.readBytes?.(f);
    if (bytes === undefined) continue;
    let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { continue; }
    const value = parseJsonDoc(text).value;
    if (value === undefined) continue;
    for (const [name, uses] of Object.entries(variableUses(value))) {
      const list = (variables[name] ??= []);
      for (const u of uses) {
        let m = list.find((x) => x.parameter === u.parameter);
        if (!m) { m = { parameter: u.parameter, below: [], above: [], mappings: 0 }; list.push(m); }
        m.mappings++;
        for (const s of u.below) if (!m.below.includes(s)) m.below.push(s);
        for (const s of u.above) if (!m.above.includes(s)) m.above.push(s);
      }
    }
  }
  return { customer, variables };
}

export function registerPressApi(app: FastifyInstance, co: Checkout): void {
  app.get("/api/press/locations", async (request, reply) => {
    const q = request.query as Record<string, unknown>;
    const customer = typeof q.customer === "string" ? q.customer : "";
    if (!/^[\w.-]+$/.test(customer)) return reply.code(400).send({ error: "customer is required" });
    const dto = pressLocations(co, customer);
    return dto ?? reply.code(404).send({ error: "No such Dali customer" });
  });
  app.get("/api/press/symbols", async (request, reply) => {
    const q = request.query as Record<string, unknown>;
    const customer = typeof q.customer === "string" ? q.customer : "";
    if (!/^[\w.-]+$/.test(customer)) return reply.code(400).send({ error: "customer is required" });
    return pressSymbols(co, customer) ?? reply.code(404).send({ error: "No such Dali customer" });
  });
  app.get("/api/press/products", async (request, reply) => {
    const q = request.query as Record<string, unknown>;
    const customer = typeof q.customer === "string" ? q.customer : "";
    if (!/^[\w.-]+$/.test(customer) || /^\.+$/.test(customer)) return reply.code(400).send({ error: "customer is required" });
    return pressProducts(co, customer) ?? reply.code(404).send({ error: "No such Dali customer" });
  });
  app.get("/api/press/templates", async (request, reply) => {
    const q = request.query as Record<string, unknown>;
    const customer = typeof q.customer === "string" ? q.customer : "";
    if (!/^[\w.-]+$/.test(customer)) return reply.code(400).send({ error: "customer is required" });
    return pressTemplates(co, customer) ?? reply.code(404).send({ error: "No such Dali customer" });
  });
  app.get("/api/press/blocks", async (request, reply) => {
    const q = request.query as Record<string, unknown>;
    const customer = typeof q.customer === "string" ? q.customer : "";
    if (!/^[\w.-]+$/.test(customer)) return reply.code(400).send({ error: "customer is required" });
    return pressBlocks(co, customer) ?? reply.code(404).send({ error: "No such Dali customer" });
  });
  app.get("/api/press/variables", async (request, reply) => {
    const q = request.query as Record<string, unknown>;
    const customer = typeof q.customer === "string" ? q.customer : "";
    if (!/^[\w.-]+$/.test(customer) || /^\.+$/.test(customer)) return reply.code(400).send({ error: "customer is required" });
    return pressVariables(co, customer) ?? reply.code(404).send({ error: "No such Dali customer" });
  });
  app.get("/api/press/symbol", async (request, reply) => {
    const q = request.query as Record<string, unknown>;
    const customer = typeof q.customer === "string" ? q.customer : "";
    const name = typeof q.name === "string" ? q.name : "";
    if (!/^[\w.-]+$/.test(customer)) return reply.code(400).send({ error: "customer is required" });
    const text = pressSymbolText(co, customer, name);
    return text === undefined ? reply.code(404).send({ error: "No such symbol" }) : { text };
  });
}
