import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { listReferences, referenceImage } from "../src/references.js";
import { newToken } from "../src/security.js";
import { writeFixture } from "./fixture.js";

/** A one-page PDF of 448 x 425 pt with a filled rectangle, its cross-reference offsets computed. */
function tinyPdf(): Buffer {
  const content = "0 0 1 rg 10 10 100 50 re f";
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 448 425] /Contents 4 0 R >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
const hasPdftoppm = (() => { try { execFileSync("pdftoppm", ["-v"], { stdio: "ignore" }); return true; } catch { return false; } })();

let refs: string;
let fx: ReturnType<typeof writeFixture>;
beforeAll(() => {
  refs = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "slayer-refs-")));
  fs.mkdirSync(path.join(refs, "Local_paper"));
  fs.writeFileSync(path.join(refs, "Local_paper", "2011Local_Paper.pdf"), tinyPdf());
  fs.writeFileSync(path.join(refs, "Local_paper", "2111Local_Paper.pdf"), tinyPdf());
  fs.writeFileSync(path.join(refs, "Local_paper", "notes.txt"), "not a page");
  fs.utimesSync(path.join(refs, "Local_paper", "2011Local_Paper.pdf"), new Date("2026-11-20"), new Date("2026-11-20"));
  fs.utimesSync(path.join(refs, "Local_paper", "2111Local_Paper.pdf"), new Date("2026-11-21"), new Date("2026-11-21"));
  fs.mkdirSync(path.join(refs, "paper_b"));
  fs.writeFileSync(path.join(refs, "paper_b", "paper_b.png"), PNG);
  fs.symlinkSync("/etc/passwd", path.join(refs, "paper_b", "evil.png"));
  fx = writeFixture();
  fx.write("dali/customers/press/products/converted/local_paper.json", JSON.stringify({ press: {}, views: [] }) + "\n");
});
afterAll(() => { fs.rmSync(refs, { recursive: true, force: true }); fx.cleanup(); });

describe("published pages of a press product", () => {
  it("lists the pages and images of the product's folder (any case), newest first; no symlinks, no other files", () => {
    expect(listReferences(refs, "dali/customers/press/products/converted/local_paper.json").map((r) => [r.name, r.kind]))
      .toEqual([["2111Local_Paper.pdf", "pdf"], ["2011Local_Paper.pdf", "pdf"]]);
    expect(listReferences(refs, "dali/customers/x/products/paper_b.json").map((r) => r.name)).toEqual(["paper_b.png"]);
    expect(listReferences(refs, "dali/customers/x/products/nothing.json")).toEqual([]);
    expect(listReferences(refs, "dali/customers/x/products/..json")).toEqual([]);
  });

  it("an image is served as it is; a name not listed is refused", async () => {
    const img = await referenceImage(refs, "dali/customers/x/products/paper_b.json", "paper_b.png");
    expect(img).toMatchObject({ type: "image/png" });
    expect(Buffer.from(img!.bytes).subarray(0, 8)).toEqual(PNG.subarray(0, 8));
    expect(await referenceImage(refs, "dali/customers/x/products/paper_b.json", "evil.png")).toBeUndefined();
    expect(await referenceImage(refs, "dali/customers/x/products/paper_b.json", "../Local_paper/2011Local_Paper.pdf")).toBeUndefined();
  });

  it.skipIf(!hasPdftoppm)("a PDF's first page is rasterised to PNG", async () => {
    const img = await referenceImage(refs, "dali/customers/press/products/converted/local_paper.json", "2111Local_Paper.pdf");
    expect(img?.type).toBe("image/png");
    expect(Buffer.from(img!.bytes).subarray(0, 4).toString("latin1")).toBe("\x89PNG");
  });

  it("the routes: without --references the list is empty and says so", async () => {
    const token = newToken();
    const headers = { authorization: `Bearer ${token}`, host: "127.0.0.1:41000" };
    const P = encodeURIComponent("dali/customers/press/products/converted/local_paper.json");
    const off = await createApp({ conf: fx.conf, token, port: () => 41000, watch: false });
    try {
      const r = await off.app.inject({ method: "GET", url: `/api/press/references?product=${P}`, headers });
      expect(r.json()).toEqual({ configured: false, references: [] });
    } finally { await off.app.close(); }
    const on = await createApp({ conf: fx.conf, token, port: () => 41000, watch: false, references: refs });
    try {
      const r = await on.app.inject({ method: "GET", url: `/api/press/references?product=${P}`, headers });
      expect(r.json().configured).toBe(true);
      expect(r.json().references.map((x: { name: string }) => x.name)).toEqual(["2111Local_Paper.pdf", "2011Local_Paper.pdf"]);
      const bad = await on.app.inject({ method: "GET", url: `/api/press/reference?product=${P}&name=nope.pdf`, headers });
      expect(bad.statusCode).toBe(404);
      const noProduct = await on.app.inject({ method: "GET", url: `/api/press/references`, headers });
      expect(noProduct.statusCode).toBe(400);
    } finally { await on.app.close(); }
  });
});
