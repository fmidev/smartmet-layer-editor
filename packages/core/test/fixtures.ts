import { memFs, type Fs } from "../src/fs.js";

/** Test helper: builds an in-memory conf tree rooted at /conf. Object values are serialised as repo-style JSON. */
export function fixture(files: Record<string, string | object>): { fs: Fs; root: string } {
  const root = "/conf";
  const out: Record<string, string> = {};
  for (const [rel, v] of Object.entries(files)) {
    out[`${root}/${rel}`] = typeof v === "string" ? v : JSON.stringify(v, null, 2) + "\n";
  }
  return { fs: memFs(out), root };
}
