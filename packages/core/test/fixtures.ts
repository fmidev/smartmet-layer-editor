import { memFs, type Fs } from "../src/fs.js";

/** Test helper: builds an in-memory conf tree rooted at /conf. Strings and bytes are kept as they are; other object values are serialised as repo-style JSON. */
export function fixture(files: Record<string, string | Uint8Array | object>): { fs: Fs; root: string } {
  const root = "/conf";
  const out: Record<string, string | Uint8Array> = {};
  for (const [rel, v] of Object.entries(files)) {
    out[`${root}/${rel}`] = typeof v === "string" || v instanceof Uint8Array ? v : JSON.stringify(v, null, 2) + "\n";
  }
  return { fs: memFs(out), root };
}
