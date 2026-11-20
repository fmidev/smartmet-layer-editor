import type { FastifyInstance } from "fastify";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { FileDto, StatusDto, TreeDto } from "../src/dto.js";
import { newToken } from "../src/security.js";
import { writeFixture } from "./fixture.js";

const token = newToken();
let fx: ReturnType<typeof writeFixture>;
let app: FastifyInstance;
let base: string;

const get = async (p: string): Promise<{ status: number; body: any }> => {
  const r = await fetch(`${base}${p}`, { headers: { authorization: `Bearer ${token}` } });
  const text = await r.text();
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    body = undefined;
  }
  return { status: r.status, body };
};
const q = encodeURIComponent;

beforeAll(async () => {
  fx = writeFixture();
  fx.write("gridding/obs_europe.json", JSON.stringify({ area: "europe", source: "observations", producer: "opendata", parameters: [{ name: "Humidity", methd: "barnes" }] }, null, 2) + "\n");
  fx.write("gridding/sub/nested.json", "{}\n");
  let port = 0;
  ({ app } = await createApp({ conf: fx.conf, token, port: () => port, watch: false, log: () => {} }));
  await app.listen({ host: "127.0.0.1", port: 0 });
  port = (app.server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 400; i++) {
    if (((await get("/api/status")).body as StatusDto).index.state === "ready") break;
    await new Promise((r) => setTimeout(r, 25));
  }
});

afterAll(async () => {
  await app?.close();
  fx?.cleanup();
});

describe("gridded producer definitions", () => {
  it("are listed in the tree", async () => {
    const t = (await get("/api/tree")).body as TreeDto;
    expect(t.gridding).toEqual(["gridding/obs_europe.json"]);
  });

  it("are checked as the WMS plugin reads them", async () => {
    const r = await get(`/api/file?file=${q("gridding/obs_europe.json")}`);
    expect(r.status).toBe(200);
    const d = r.body as FileDto;
    expect(d.text).toContain("opendata");
    expect(d.issues.map((i) => [i.code, i.path?.join(".")])).toContainEqual(["gridding-invalid", "parameters.0.methd"]);
    expect(d.issues.map((i) => i.code)).toContain("gridding-advice");
  });

  it("only gridding/<name>.json is reachable outside the roots", async () => {
    expect((await get(`/api/file?file=${q("gridding/sub/nested.json")}`)).status).not.toBe(200);
    expect((await get(`/api/file?file=${q("gridding/../x.json")}`)).status).not.toBe(200);
  });
});
