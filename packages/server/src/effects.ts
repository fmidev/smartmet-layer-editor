// The SVG filter library a product's layers can name with "filter": "url(#name)": the customer's filters/
// directory first, then <root>/resources/filters (the lookup order of wms/Plugin.cpp). Read only; `dir` is where
// a new effect from the catalogue is written (the shared library).

import type { FastifyInstance } from "fastify";
import { filterParams, type Checkout } from "@smartmet-layer-editor/core";
import type { FilterLibraryDto } from "./dto.js";
import { toAbs } from "./paths.js";

const listFiles = (co: Checkout, rel: string): string[] => {
  const abs = toAbs(co, rel);
  if (abs === undefined || !co.fs.isDir(abs)) return [];
  return co.fs.list(abs).filter((e) => !e.isDir && !e.isSymlink && !e.name.startsWith(".")).map((e) => e.name).sort();
};

/** The filters a product (a checkout-relative product path) can use; undefined when it is not a product path. */
export function filterLibrary(co: Checkout, product: string): FilterLibraryDto | undefined {
  const segs = product.split("/");
  if (segs.length < 5 || segs[1] !== "customers" || segs[3] !== "products" || !/^[\w.-]+$/.test(segs[2]!) || /^\.+$/.test(segs[2]!)) return undefined;
  const root = segs[0]!;
  if (!(co.roots as string[]).includes(root)) return undefined;
  const own = `${root}/customers/${segs[2]}/filters`;
  // new effects go to the shared library: a customer seldom has a filters/ directory, and none is created
  const dir = `${root}/resources/filters`;
  const filters: FilterLibraryDto["filters"] = [];
  for (const [base, isOwn] of [[own, true], [dir, false]] as const) {
    // <name>.svg is tried before <name> (Plugin::resolveSvgPath)
    const files = listFiles(co, base);
    for (const fn of [...files.filter((f) => f.endsWith(".svg")), ...files.filter((f) => !f.endsWith(".svg"))]) {
      const name = fn.endsWith(".svg") ? fn.slice(0, -4) : fn;
      if (name === "" || filters.some((f) => f.name === name)) continue;
      const file = `${base}/${fn}`;
      const abs = toAbs(co, file);
      const text = abs === undefined ? undefined : co.fs.readText(abs);
      if (text === undefined || !/<filter\b/.test(text)) continue;
      filters.push({ name, file, own: isOwn, params: filterParams(text) });
    }
  }
  filters.sort((a, b) => Number(b.own) - Number(a.own) || a.name.localeCompare(b.name));
  return { dir, filters };
}

export function registerEffectsApi(app: FastifyInstance, co: Checkout): void {
  app.get("/api/effects", async (request, reply) => {
    const q = request.query as Record<string, unknown>;
    const lib = typeof q.product === "string" ? filterLibrary(co, q.product) : undefined;
    return lib ?? reply.code(400).send({ error: "product must be a product file of the checkout" });
  });
}
