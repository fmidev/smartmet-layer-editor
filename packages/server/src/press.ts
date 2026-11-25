// Press maintenance endpoints: the locations of a customer's press products (Dali products with a `press` block).

import type { FastifyInstance } from "fastify";
import { groupLocations, listCustomers, listProducts, parseJsonDoc, symbolRefs, templateInfo, type Checkout, type JsonValue } from "@smartmet-layer-editor/core";
import type { PressLocationsDto, PressSymbolsDto, PressTemplatesDto } from "./dto.js";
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
  app.get("/api/press/templates", async (request, reply) => {
    const q = request.query as Record<string, unknown>;
    const customer = typeof q.customer === "string" ? q.customer : "";
    if (!/^[\w.-]+$/.test(customer)) return reply.code(400).send({ error: "customer is required" });
    return pressTemplates(co, customer) ?? reply.code(404).send({ error: "No such Dali customer" });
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
