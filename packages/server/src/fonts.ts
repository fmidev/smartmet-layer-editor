// The fonts the SmartMet Server's text measuring would use (pango with fontconfig, press-layers.md textblock), for
// the browser to draw and measure with the same files: GET /api/fonts resolves families with fc-match on this
// machine (the right answer when the SmartMet Server runs here too), GET /api/fonts/file serves a resolved file.
// Only files fc-match named are served.

import type { FastifyInstance } from "fastify";
import * as fs from "node:fs";
import * as path from "node:path";
import type { FontFacesDto } from "./dto.js";
import { runProcess } from "./run.js";

const FONT_TYPES: Record<string, string> = { ".ttf": "font/ttf", ".otf": "font/otf", ".woff": "font/woff", ".woff2": "font/woff2", ".ttc": "font/collection" };
const MAX_FAMILIES = 16;
const MAX_BYTES = 32 * 1024 * 1024;

/** The face fontconfig picks for a family, weight and style: its file and its own family name. */
async function match(family: string, bold: boolean, italic: boolean): Promise<{ file: string; family: string } | undefined> {
  const pattern = `${family.replace(/[:\\-]/g, (c) => `\\${c}`)}:weight=${bold ? 200 : 80}:slant=${italic ? 100 : 0}`;
  const r = await runProcess("fc-match", ["-f", "%{file}|%{family[0]}", pattern], process.cwd(), { env: process.env, timeoutMs: 5000, maxOutput: 64 * 1024 });
  if (r.code !== 0) return undefined;
  const [file, own] = r.stdout.toString("utf8").split("|");
  if (!file || !path.isAbsolute(file) || !(path.extname(file).toLowerCase() in FONT_TYPES)) return undefined;
  return { file, family: own ?? "" };
}

export function registerFontsApi(app: FastifyInstance): void {
  /** id → file, of the files fc-match named (the only ones served) */
  const files = new Map<string, string>();
  const idOf = (file: string) => {
    for (const [id, f] of files) if (f === file) return id;
    const id = String(files.size + 1);
    files.set(id, file);
    return id;
  };

  app.get("/api/fonts", async (request, reply) => {
    const raw = (request.query as { families?: unknown }).families;
    let families: string[];
    try {
      const v: unknown = typeof raw === "string" ? JSON.parse(raw) : undefined;
      if (!Array.isArray(v) || v.length > MAX_FAMILIES || !v.every((x) => typeof x === "string" && x.length > 0 && x.length < 100)) throw new Error();
      families = v as string[];
    } catch {
      return reply.code(400).send({ error: "families must be a JSON array of family names" });
    }
    const out: FontFacesDto = { faces: [], unresolved: [] };
    for (const family of families) {
      let any = false;
      for (const [bold, italic] of [[false, false], [true, false], [false, true], [true, true]] as const) {
        const m = await match(family, bold, italic);
        if (!m) continue;
        any = true;
        out.faces.push({ family, weight: bold ? "bold" : "normal", style: italic ? "italic" : "normal", id: idOf(m.file), file: path.basename(m.file),
          ...(m.family.toLowerCase() !== family.toLowerCase() ? { substitute: m.family } : {}) });
      }
      if (!any) out.unresolved.push(family);
    }
    return out;
  });

  app.get("/api/fonts/file", async (request, reply) => {
    const id = (request.query as { id?: unknown }).id;
    const file = typeof id === "string" ? files.get(id) : undefined;
    if (file === undefined) return reply.code(404).send({ error: "Unknown font" });
    let bytes: Buffer;
    try {
      if (fs.statSync(file).size > MAX_BYTES) return reply.code(422).send({ error: "The font file is too large" });
      bytes = fs.readFileSync(file);
    } catch {
      return reply.code(404).send({ error: "The font file cannot be read" });
    }
    return reply.header("content-type", FONT_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream").header("cache-control", "private, max-age=3600").send(bytes);
  });
}
