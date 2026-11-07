import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.join(import.meta.dirname, "../src");
const WRITES = /\b(writeFile|appendFile|rename|unlink|rm|rmdir|mkdir|copyFile|truncate|createWriteStream|symlink|chmod|utimes|write|cp|link)(Sync)?\b/;

describe("read-only", () => {
  it("server source never writes", () => {
    const files = fs.readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(0);
    const offenders = files.filter((f) => WRITES.test(fs.readFileSync(path.join(SRC, f), "utf8")));
    expect(offenders).toEqual([]);
  });
});
