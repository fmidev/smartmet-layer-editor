import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.join(import.meta.dirname, "../src");
/** Calls of node:fs functions that change files (or open them, possibly for writing). */
const WRITES = /\b(writeFile|appendFile|rename|unlink|rm|rmdir|mkdir|mkdtemp|copyFile|truncate|ftruncate|createWriteStream|symlink|chmod|fchmod|lchmod|chown|utimes|futimes|lutimes|write|writev|cp|link|open|openAsBlob)(Sync)?\s*\(/;
/** The one module that writes the checkout (spec §7.3): edits, copies, undo/redo. */
const WRITER = "write.ts";
/** Writes only its own temporary directory (the managed smartmetd's configuration; smartmetd.test checks the checkout stays untouched). */
const TEMP_WRITER = "smartmetd.ts";

describe("read-only", () => {
  it("server source writes only in write.ts (and smartmetd.ts, its temp directory)", () => {
    const files = fs.readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
    expect(files).toContain(WRITER);
    const offenders = files.filter((f) => f !== WRITER && f !== TEMP_WRITER && WRITES.test(fs.readFileSync(path.join(SRC, f), "utf8")));
    expect(offenders).toEqual([]);
  });
});
