import type { FastifyInstance } from "fastify";
import { spawnSync } from "node:child_process";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { FontFacesDto } from "../src/dto.js";
import { newToken } from "../src/security.js";
import { writeFixture } from "./fixture.js";

const token = newToken();
let app: FastifyInstance;
let base: string;
const haveFc = spawnSync("fc-match", ["--version"]).status === 0;
const get = async (p: string) => {
  const r = await fetch(`${base}${p}`, { headers: { authorization: `Bearer ${token}` } });
  return { status: r.status, type: r.headers.get("content-type"), body: r.headers.get("content-type")?.startsWith("application/json") ? await r.json() : await r.arrayBuffer() };
};

beforeAll(async () => {
  const fx = writeFixture();
  let port = 0;
  ({ app } = await createApp({ conf: fx.conf, token, port: () => port, watch: false, log: () => {} }));
  await app.listen({ host: "127.0.0.1", port: 0 });
  port = (app.server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
});
afterAll(async () => { await app.close(); });

describe("fonts api", () => {
  it("refuses bad requests and unknown files", async () => {
    expect((await get("/api/fonts")).status).toBe(400);
    expect((await get(`/api/fonts?families=${encodeURIComponent("[1]")}`)).status).toBe(400);
    expect((await get("/api/fonts/file?id=999")).status).toBe(404);
  });
  it.skipIf(!haveFc)("resolves a family with fontconfig and serves its files", async () => {
    const r = await get(`/api/fonts?families=${encodeURIComponent(JSON.stringify(["sans-serif"]))}`);
    expect(r.status).toBe(200);
    const d = r.body as FontFacesDto;
    expect(d.faces.length).toBeGreaterThan(0);
    expect(d.faces.every((f) => f.family === "sans-serif")).toBe(true);
    const f = await get(`/api/fonts/file?id=${d.faces[0]!.id}`);
    expect(f.status).toBe(200);
    expect(f.type).toMatch(/^font\//);
    expect((f.body as ArrayBuffer).byteLength).toBeGreaterThan(1000);
  });
});
