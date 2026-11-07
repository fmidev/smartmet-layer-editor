import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/util/sha256.js";

describe("sha256Hex", () => {
  it("known vectors", () => {
    expect(sha256Hex(new Uint8Array())).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(sha256Hex(new TextEncoder().encode("abc"))).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("equals node:crypto for every length around the block boundaries and a large input", () => {
    let seed = 1;
    const rand = () => ((seed = (seed * 1103515245 + 12345) >>> 0) >>> 16) & 0xff;
    for (const n of [...Array.from({ length: 140 }, (_, i) => i), 1000, 4096, 100_003]) {
      const b = Uint8Array.from({ length: n }, rand);
      expect(sha256Hex(b), `length ${n}`).toBe(createHash("sha256").update(b).digest("hex"));
    }
  });
});
