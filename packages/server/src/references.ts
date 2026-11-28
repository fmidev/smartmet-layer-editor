// The published pages of press products (--references <dir>): <dir>/<product name>/<files>, PDFs and images, laid
// over the rendered page on the press canvas. The directory is outside the checkout and only ever read.

import * as fs from "node:fs";
import * as path from "node:path";
import type { FastifyInstance } from "fastify";
import { runProcess } from "./run.js";

export type ReferenceKind = "pdf" | "image";
export interface ReferenceDto { name: string; kind: ReferenceKind; modified: string }

const TYPES: Record<string, { kind: ReferenceKind; type: string }> = {
  ".pdf": { kind: "pdf", type: "application/pdf" },
  ".png": { kind: "image", type: "image/png" },
  ".gif": { kind: "image", type: "image/gif" },
  ".jpg": { kind: "image", type: "image/jpeg" },
  ".jpeg": { kind: "image", type: "image/jpeg" },
};
/** The resolution of a rasterised PDF page: sharp up to about 2.5 times the page's own size. */
const DPI = 180;
const CACHE_MAX = 16;

/** The folder of the product: its file name without `.json`, matched without regard to case; never a symlink. */
function folderOf(root: string, product: string): string | undefined {
  const name = path.basename(product).replace(/\.json$/i, "").toLowerCase();
  if (name === "" || name.startsWith(".")) return undefined;
  let entries: fs.Dirent[];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return undefined; }
  const hit = entries.find((e) => e.isDirectory() && e.name.toLowerCase() === name);
  return hit ? path.join(root, hit.name) : undefined;
}

/** The pages and images of the product, newest first. */
export function listReferences(root: string, product: string): ReferenceDto[] {
  const dir = folderOf(root, product);
  if (!dir) return [];
  const out: (ReferenceDto & { t: number })[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const t = TYPES[path.extname(e.name).toLowerCase()];
    if (!t || !e.isFile() || e.name.startsWith(".")) continue;
    const st = fs.statSync(path.join(dir, e.name));
    out.push({ name: e.name, kind: t.kind, modified: st.mtime.toISOString(), t: st.mtimeMs });
  }
  return out.sort((a, b) => b.t - a.t || b.name.localeCompare(a.name)).map(({ t: _t, ...r }) => r);
}

const cache = new Map<string, { bytes: Uint8Array; type: string }>();

/** The first page as PNG: pdftoppm writes it to its standard output (no output name), no file is written. */
async function rasterise(file: string): Promise<Uint8Array> {
  const r = await runProcess("pdftoppm", ["-r", String(DPI), "-png", "-singlefile", "-f", "1", "-l", "1", file], path.dirname(file),
    { env: { PATH: process.env.PATH ?? "/usr/bin:/bin" }, timeoutMs: 30_000, maxOutput: 64 * 1024 * 1024, nice: true });
  if (r.spawnError === "ENOENT") throw new Error("pdftoppm is not installed (poppler-utils)");
  if (r.code !== 0 || r.stdout.length === 0) throw new Error(`pdftoppm failed${r.timedOut ? " (timed out)" : ""}: ${r.stderr.trim().split("\n")[0] ?? ""}`);
  return new Uint8Array(r.stdout);
}

/** The image of a listed page: an image file as it is, a PDF's first page as PNG. Undefined: not listed. */
export async function referenceImage(root: string, product: string, name: string): Promise<{ bytes: Uint8Array; type: string } | undefined> {
  const ref = listReferences(root, product).find((r) => r.name === name);
  const dir = folderOf(root, product);
  if (!ref || !dir) return undefined;
  const file = path.join(dir, ref.name);
  if (ref.kind === "image") return { bytes: new Uint8Array(fs.readFileSync(file)), type: TYPES[path.extname(name).toLowerCase()]!.type };
  const key = `${file}|${ref.modified}|${DPI}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const img = { bytes: await rasterise(file), type: "image/png" };
  cache.set(key, img);
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  return img;
}

export function registerReferenceApi(app: FastifyInstance, root: string | undefined): void {
  const productOf = (q: Record<string, unknown>) => (typeof q.product === "string" && q.product.endsWith(".json") ? q.product : undefined);
  app.get("/api/press/references", async (request, reply) => {
    const product = productOf(request.query as Record<string, unknown>);
    if (!product) return reply.code(400).send({ error: "product is required" });
    return { configured: root !== undefined, references: root ? listReferences(root, product) : [] };
  });
  app.get("/api/press/reference", async (request, reply) => {
    const q = request.query as Record<string, unknown>;
    const product = productOf(q), name = typeof q.name === "string" ? q.name : "";
    if (!product || name === "") return reply.code(400).send({ error: "product and name are required" });
    const img = root ? await referenceImage(root, product, name) : undefined;
    if (!img) return reply.code(404).send({ error: "No such published page" });
    return reply.header("content-type", img.type).header("cache-control", "private, max-age=300").send(Buffer.from(img.bytes));
  });
}
