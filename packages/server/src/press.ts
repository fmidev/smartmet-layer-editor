// Press maintenance endpoints: the locations of a customer's press products (Dali products with a `press` block).

import type { FastifyInstance } from "fastify";
import { groupLocations, listCustomers, listProducts, parseJsonDoc, type Checkout, type JsonValue } from "@smartmet-layer-editor/core";
import type { PressLocationsDto } from "./dto.js";
import { toRel } from "./paths.js";
import { sha256 } from "./write.js";

export function pressLocations(co: Checkout, customer: string): PressLocationsDto | undefined {
  if (!co.roots.includes("dali") || !listCustomers(co, "dali").includes(customer)) return undefined;
  const products: PressLocationsDto["products"] = [];
  const values: { file: string; value: JsonValue }[] = [];
  for (const p of listProducts(co, "dali", customer)) {
    const bytes = co.fs.readBytes?.(p.file);
    if (bytes === undefined) continue;
    let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { continue; }
    const value = parseJsonDoc(text).value;
    if (value === null || typeof value !== "object" || Array.isArray(value) || !("press" in value)) continue;
    const rel = toRel(co, p.file);
    products.push({ file: rel, hash: sha256(bytes) });
    values.push({ file: rel, value });
  }
  return { customer, products, groups: groupLocations(values) };
}

export function registerPressApi(app: FastifyInstance, co: Checkout): void {
  app.get("/api/press/locations", async (request, reply) => {
    const q = request.query as Record<string, unknown>;
    const customer = typeof q.customer === "string" ? q.customer : "";
    if (!/^[\w.-]+$/.test(customer)) return reply.code(400).send({ error: "customer is required" });
    const dto = pressLocations(co, customer);
    return dto ?? reply.code(404).send({ error: "No such Dali customer" });
  });
}
