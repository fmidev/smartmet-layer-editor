// The preview proxy against a fake SmartMet Server (a Fastify instance on an ephemeral port).
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import type { PreviewBasemapsDto, PreviewCapabilitiesDto, PreviewCnfDto, PreviewOptionsDto } from "../src/dto.js";
import { parseCapabilities } from "../src/capabilities.js";
import { utimesSync } from "node:fs";
import { join } from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basemapStyles, lonLatTo3857, UNLISTED_NOTE, UNPUBLISHED_NOTE_EXTERNAL, UNPUBLISHED_NOTE_MANAGED, unlistedNote } from "../src/preview.js";
import { newToken } from "../src/security.js";
import { SmartmetManager } from "../src/smartmetd.js";
import { writeFixture } from "./fixture.js";

const token = newToken();
let fx: ReturnType<typeof writeFixture>;
let app: FastifyInstance;
let offApp: FastifyInstance;
let upstream: FastifyInstance;
let base: string;
let offBase: string;
let port: number;
let offPort: number;

interface Seen { path: string; query: Record<string, string> }
const seen: Seen[] = [];
/** the next answer per upstream path ("/wms" GetMap etc. and "/dali"); default: a PNG */
let answer: (s: Seen, reply: FastifyReply) => unknown;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const pngAnswer = (_s: Seen, reply: FastifyReply) => reply.type("image/png").send(PNG);

const CAPS = `<?xml version="1.0" encoding="UTF-8"?>
<WMS_Capabilities version="1.3.0" xmlns="http://www.opengis.net/wms">
<Capability>
  <!-- a comment with <Layer> in it -->
  <Layer>
    <Title>root</Title>
    <Dimension name="elevation" units="hPa">1000,850,500</Dimension>
    <Layer queryable="1">
      <Name>fmi:temperature</Name>
      <Title>Temperature &amp; more</Title>
      <BoundingBox CRS="EPSG:4326" minx="1" miny="2" maxx="3" maxy="4"/>
      <BoundingBox CRS="EPSG:3857" minx="-1000" miny="6000000" maxx="5000000" maxy="12000000"/>
      <Dimension name="time" units="ISO8601" default="2008-08-05T05:00:00Z" current="1">2008-08-05T03:00:00Z/2008-08-05T06:00:00Z/PT1H</Dimension>
      <Style><Name>default</Name><Title>Default style</Title></Style>
      <Style><Name>warm</Name><Title><![CDATA[Warm <colours>]]></Title></Style>
    </Layer>
    <Layer><Name>fmi:v1</Name><Dimension name="time" units="ISO8601">2008-08-05T00:00:00Z,2008-08-05T06:00:00Z</Dimension></Layer>
  </Layer>
</Capability>
</WMS_Capabilities>`;
/** The basemap namespace (namespace=basemap) of the server, as SmartMet Server answers it. */
const BASEMAP_CAPS = `<?xml version="1.0" encoding="UTF-8"?>
<WMS_Capabilities version="1.3.0" xmlns="http://www.opengis.net/wms"><Capability><Layer><Title>root</Title>
  <Layer><Name>basemap:osm:meteo-light</Name><Title>Meteo light</Title><Style><Name>default</Name></Style></Layer>
  <Layer><Name>basemap:osm-labels:meteo-light</Name><Title>Labels</Title></Layer>
  <Layer><Name>basemap:osm:meteo-dark</Name></Layer>
</Layer></Capability></WMS_Capabilities>`;
let capsFetches = 0;
/** GetCapabilities answers after this long */
let capsDelayMs = 0;
let upUrl: string;
const thumbs = mkdtempSync(join(tmpdir(), "preview-thumbs-"));

beforeAll(async () => {
  fx = writeFixture();
  fx.write(
    "wms/customers/fmi/products/proj.json",
    JSON.stringify({ title: "P", projection: { crs: "EPSG:3857", bbox: "0,0,2000,1000", xsize: 200, ysize: 100 }, styles: [{ name: "night", layers: [] }], views: [] }) + "\n",
  );
  fx.write("wms/customers/fmi/products/lonlat.json", JSON.stringify({ title: "L", projection: { crs: "EPSG:4326", bbox: "0,0,10,10" }, views: [] }) + "\n");
  fx.write("dali/customers/fmi/products/sub/e.json", '{ "title": "E", "views": [] }\n');

  upstream = Fastify();
  upstream.get("/*", async (request, reply) => {
    const s: Seen = { path: request.url.split("?")[0], query: { ...(request.query as Record<string, string>) } };
    seen.push(s);
    if (s.path === "/wms" && s.query.request === "GetCapabilities") {
      capsFetches++;
      if (capsDelayMs > 0) await new Promise((res) => setTimeout(res, capsDelayMs));
      return reply.type("text/xml").send(s.query.namespace === "basemap" ? BASEMAP_CAPS : CAPS);
    }
    return answer(s, reply);
  });
  await upstream.listen({ host: "127.0.0.1", port: 0 });
  upUrl = `http://127.0.0.1:${(upstream.server.address() as AddressInfo).port}`;

  const smartmet = new SmartmetManager({ mode: "external", url: upUrl });
  ({ app } = await createApp({ conf: fx.conf, token, port: () => port, watch: false, smartmet, preview: { timeoutMs: 1500, maxBytes: 4096, thumbnailDir: thumbs, compare: `${upUrl}/prod` } }));
  await app.listen({ host: "127.0.0.1", port: 0 });
  port = (app.server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;

  ({ app: offApp } = await createApp({ conf: fx.conf, token, port: () => offPort, watch: false, preview: { thumbnailDir: thumbs } }));
  await offApp.listen({ host: "127.0.0.1", port: 0 });
  offPort = (offApp.server.address() as AddressInfo).port;
  offBase = `http://127.0.0.1:${offPort}`;
});

afterAll(async () => {
  await app?.close();
  await offApp?.close();
  await upstream?.close();
  fx?.cleanup();
  rmSync(thumbs, { recursive: true, force: true });
});

beforeEach(() => {
  seen.length = 0;
  answer = pngAnswer;
});

async function get(path: string, b = base, auth = true) {
  const r = await fetch(`${b}${path}`, auth ? { headers: { authorization: `Bearer ${token}` } } : {});
  const bytes = Buffer.from(await r.arrayBuffer());
  let body: any;
  try {
    body = JSON.parse(bytes.toString("utf8"));
  } catch {
    body = undefined;
  }
  return { status: r.status, type: r.headers.get("content-type"), bytes, body };
}

const q = (o: Record<string, string>) => new URLSearchParams(o).toString();
/** upstream requests other than GetCapabilities */
const renders = () => seen.filter((s) => s.query.request !== "GetCapabilities");

describe("preview map", () => {
  it("wms map url built", async () => {
    const r = await get(`/api/preview/map?${q({ product: "wms/customers/fmi/products/temperature.json", style: "default", time: "2008-08-05T12:00:00Z", elevation: "850", width: "600", height: "1000", format: "png" })}`);
    expect(r.status).toBe(200);
    expect(r.type).toBe("image/png");
    expect(r.bytes.equals(PNG)).toBe(true);
    const [s] = renders();
    expect(s.path).toBe("/wms");
    // the capabilities box (5001000 x 6e6) made taller for the 600x1000 aspect: x stays, y grows around 9e6
    expect(s.query).toEqual({
      service: "WMS",
      request: "GetMap",
      version: "1.3.0",
      layers: "fmi:temperature",
      styles: "default",
      crs: "EPSG:3857",
      bbox: "-1000,4832500,5000000,13167500",
      width: "600",
      height: "1000",
      format: "image/png",
      transparent: "true",
      time: "2008-08-05T12:00:00Z",
      elevation: "850",
    });
  });

  it("wms: qid=1 asks the server to mark the layers (click-to-select); without it nothing is marked", async () => {
    await get(`/api/preview/map?${q({ product: "wms/customers/fmi/products/proj.json", format: "svg", qid: "1" })}`);
    expect(renders().at(-1)!.query.qidattributes).toBe("1");
    await get(`/api/preview/map?${q({ product: "wms/customers/fmi/products/proj.json", format: "svg" })}`);
    expect(renders().at(-1)!.query.qidattributes).toBeUndefined();
  });

  it("wms: a box asked for (panned or zoomed) is fitted to the image; the box drawn is in X-Bbox", async () => {
    const ask = (extra: Record<string, string>) => fetch(`${base}/api/preview/map?${q({ product: "wms/customers/fmi/products/proj.json", width: "200", height: "100", ...extra })}`,
      { headers: { authorization: `Bearer ${token}` } });
    let r = await ask({});
    expect(r.headers.get("x-bbox")).toBe("0,0,2000,1000");
    seen.length = 0;
    r = await ask({ bbox: "1000,0,2000,1000" });
    expect(r.status).toBe(200);
    expect(renders()[0].query.bbox).toBe("500,0,2500,1000");
    expect(r.headers.get("x-bbox")).toBe("500,0,2500,1000");
    for (const bad of ["1,2,3", "5,0,1,1", "a,b,c,d"]) expect((await ask({ bbox: bad })).status).toBe(400);
  });

  it("wms bbox from the product projection, a variant name, svg", async () => {
    answer = (_s, reply) => reply.type("image/svg+xml").send("<svg/>");
    let r = await get(`/api/preview/map?${q({ product: "wms/customers/fmi/products/proj.json", width: "200", height: "100", format: "svg", style: "night" })}`);
    expect(r.status).toBe(200);
    expect(renders()[0].query).toMatchObject({ layers: "fmi:proj", bbox: "0,0,2000,1000", format: "image/svg+xml", styles: "night" });
    expect(renders()[0].query.time).toBeUndefined();

    expect(r.type).toBe("image/svg+xml");
    expect(r.bytes.toString()).toBe("<svg/>");
    answer = pngAnswer;
    seen.length = 0;
    r = await get(`/api/preview/map?${q({ product: "wms/customers/fmi/products/variants.json", variant: "fmi:v2", width: "100", height: "100" })}`);
    expect(r.status).toBe(200);
    expect(renders()[0].query).toMatchObject({ layers: "fmi:v2", bbox: "-2000000,4000000,5500000,11500000", styles: "" });

    seen.length = 0;
    r = await get(`/api/preview/map?${q({ product: "wms/customers/fmi/products/lonlat.json", width: "100", height: "100" })}`);
    expect(r.status).toBe(200);
    const [x1, y1, x2, y2] = renders()[0].query.bbox.split(",").map(Number);
    const [ex, ey] = lonLatTo3857(10, 10);
    expect(ey).toBeGreaterThan(ex);
    expect(y1).toBeCloseTo(0, 2);
    expect(y2).toBeCloseTo(ey, 2);
    expect(x2 - x1).toBeCloseTo(ey, 2);
    expect((x1 + x2) / 2).toBeCloseTo(ex / 2, 2);
  });

  it("dali map url built", async () => {
    const r = await get(`/api/preview/map?${q({ product: "dali/customers/fmi/products/sub/e.json", time: "2008-08-05T12:00:00Z" })}`);
    expect(r.status).toBe(200);
    const [s] = renders();
    expect(s.path).toBe("/dali");
    expect(s.query).toEqual({ customer: "fmi", product: "sub/e", type: "png", time: "200808051200" });
  });

  it("dali svg with qid marking asks for qidattributes", async () => {
    answer = (_s, reply) => reply.code(200).type("image/svg+xml").send("<svg/>");
    const r = await get(`/api/preview/map?${q({ product: "dali/customers/fmi/products/sub/e.json", format: "svg", qid: "1" })}`);
    expect(r.status).toBe(200);
    expect(renders()[0].query).toEqual({ customer: "fmi", product: "sub/e", type: "svg", qidattributes: "1" });
  });

  it("dali runtime and dayshift are passed on", async () => {
    const r = await get(`/api/preview/map?${q({ product: "dali/customers/fmi/products/sub/e.json", runtime: "2026-11-22T13:00:00Z", dayshift: "-1" })}`);
    expect(r.status).toBe(200);
    expect(renders()[0].query).toEqual({ customer: "fmi", product: "sub/e", type: "png", runtime: "20261122T1300", dayshift: "-1" });
    expect((await get(`/api/preview/map?${q({ product: "dali/customers/fmi/products/sub/e.json", dayshift: "x" })}`)).status).toBe(400);
    expect((await get(`/api/preview/map?${q({ product: "wms/customers/fmi/products/proj.json", dayshift: "1" })}`)).status).toBe(400);
  });

  it("dali pdf: the print file as the server makes it; not for wms", async () => {
    answer = (_s, reply) => reply.code(200).type("application/pdf").send(Buffer.from("%PDF-1.4"));
    const r = await get(`/api/preview/map?${q({ product: "dali/customers/fmi/products/sub/e.json", format: "pdf", time: "2008-08-05T12:00:00Z" })}`);
    expect(r.status).toBe(200);
    expect(r.type).toBe("application/pdf");
    expect(renders()[0].query).toEqual({ customer: "fmi", product: "sub/e", type: "pdf", time: "200808051200" });
    expect((await get(`/api/preview/map?${q({ product: "wms/customers/fmi/products/proj.json", format: "pdf" })}`)).status).toBe(400);
  });

  it("the producers with data: the server's admin list, by name with aliases and loaded files", async () => {
    answer = (s, reply) => s.path === "/admin" && s.query.what === "producers" && s.query.format === "json"
      ? reply.type("application/json").send(JSON.stringify([
        { "#": 1, Producer: "pal_skandinavia", aliases: "kap, pal", NumberOfLoadedFiles: 1 },
        { "#": 2, Producer: "kriging_suomi_snow", aliases: "", NumberOfLoadedFiles: 0 },
      ]))
      : reply.code(404).send("no");
    const r = await get("/api/smartmet/producers");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ available: true, producers: [
      { name: "pal_skandinavia", aliases: ["kap", "pal"], files: 1 },
      { name: "kriging_suomi_snow", aliases: [], files: 0 },
    ] });
    answer = (_s, reply) => reply.code(403).send("forbidden");
    expect((await get("/api/smartmet/producers")).body).toEqual({ available: false, reason: "The server does not list its producers (403)" });
    expect((await get("/api/smartmet/producers", offBase)).status).toBe(503);
  });

  it("qid marking is refused for png (Dali and WMS)", async () => {
    let r = await get(`/api/preview/map?${q({ product: "dali/customers/fmi/products/sub/e.json", qid: "1" })}`);
    expect(r.status).toBe(400);
    r = await get(`/api/preview/map?${q({ product: "wms/customers/fmi/products/proj.json", qid: "1" })}`);
    expect(r.status).toBe(400);
  });

  it("upstream ServiceException → 502 text", async () => {
    answer = (_s, reply) =>
      reply
        .code(400)
        .type("text/xml")
        .send('<?xml version="1.0"?>\n<ServiceExceptionReport version="1.3.0">\n  <ServiceException code="X">\n    Failed to generate product &amp; more\n  </ServiceException>\n</ServiceExceptionReport>');
    const r = await get(`/api/preview/map?${q({ product: "wms/customers/fmi/products/temperature.json" })}`);
    expect(r.status).toBe(502);
    expect(r.body).toEqual({ error: "server", status: 400, text: "Failed to generate product & more" });
  });

  it("X-Dali-Error surfaced", async () => {
    answer = (_s, reply) => reply.code(400).header("X-Dali-Error", "[Runtime error] Failed to read 'esri.europe_country_wgs84' from the database").send("");
    const r = await get(`/api/preview/map?${q({ product: "dali/customers/fmi/products/d.json" })}`);
    expect(r.status).toBe(502);
    expect(r.body).toEqual({ error: "server", status: 400, text: "[Runtime error] Failed to read 'esri.europe_country_wgs84' from the database" });
  });

  it("checkout path redacted", async () => {
    answer = (_s, reply) => reply.code(400).header("X-Dali-Error", `Product file not found! File: ${fx.conf}/dali/customers/fmi/products/d.json`).send("");
    const r = await get(`/api/preview/map?${q({ product: "dali/customers/fmi/products/d.json" })}`);
    expect(r.status).toBe(502);
    expect(r.body.text).toBe("Product file not found! File: <checkout>/dali/customers/fmi/products/d.json");
    expect(JSON.stringify(r.body)).not.toContain(fx.tmp);
  });

  it("a 200 that is not an image is an error; a redirect is not followed", async () => {
    answer = (_s, reply) => reply.type("text/html").send("<html>hello</html>");
    let r = await get(`/api/preview/map?${q({ product: "dali/customers/fmi/products/d.json" })}`);
    expect(r.status).toBe(502);
    answer = (_s, reply) => reply.redirect("http://example.com/x", 302);
    r = await get(`/api/preview/map?${q({ product: "dali/customers/fmi/products/d.json" })}`);
    expect(r.status).toBe(502);
    expect(r.body).toMatchObject({ error: "server", status: 302 });
  });

  it("timeout → 502 with status 0", async () => {
    answer = async (_s, reply) => {
      await new Promise((res) => setTimeout(res, 3000));
      return reply.type("image/png").send(PNG);
    };
    const r = await get(`/api/preview/map?${q({ product: "dali/customers/fmi/products/d.json" })}`);
    expect(r.status).toBe(502);
    expect(r.body).toMatchObject({ error: "server", status: 0 });
    expect(r.body.text).toMatch(/^no answer within \d+ s$/);
  });

  it("image answers are sandboxed; oversized answers refused", async () => {
    let r = await get(`/api/preview/map?${q({ product: "dali/customers/fmi/products/d.json" })}`);
    expect(r.status).toBe(200);
    const res = await fetch(`${base}/api/preview/map?${q({ product: "dali/customers/fmi/products/d.json" })}`, { headers: { authorization: `Bearer ${token}` } });
    expect(res.headers.get("content-security-policy")).toMatch(/^sandbox; default-src 'none'/);
    expect(res.headers.get("cache-control")).toBe("no-store");
    await res.arrayBuffer();
    answer = (_s, reply) => reply.type("image/png").send(Buffer.alloc(5000));
    r = await get(`/api/preview/map?${q({ product: "dali/customers/fmi/products/d.json" })}`);
    expect(r.status).toBe(502);
    expect(r.body).toMatchObject({ status: 0, text: "the server's answer is larger than 4 kB" });
  });

  it("no server → 503", async () => {
    for (const route of ["map", "legend", "options", "cnf"]) {
      const r = await get(`/api/preview/${route}?${q({ product: "wms/customers/fmi/products/temperature.json" })}`, offBase);
      expect(r.status).toBe(503);
      expect(r.body).toMatchObject({ error: "no-server", status: { mode: "off", state: "off" } });
    }
  });

  it("token required", async () => {
    for (const route of ["map", "legend", "options", "cnf"]) {
      const r = await get(`/api/preview/${route}?${q({ product: "wms/customers/fmi/products/temperature.json" })}`, base, false);
      expect(r.status).toBe(401);
      const t = await get(`/api/preview/${route}?${q({ product: "wms/customers/fmi/products/temperature.json", token })}`, base, false);
      expect(t.status).toBe(401);
    }
    expect(renders()).toEqual([]);
  });

  it("cannot reach other paths or hosts", async () => {
    const bad: Record<string, string>[] = [
      { product: "wms/customers/fmi/products/../products/temperature.json" },
      { product: "/etc/passwd" },
      { product: "http://example.com/wms" },
      { product: "wms/customers/fmi/layers/isobands/t.json" },
      { product: "wms/customers/fmi/products/temperature.json", style: "x&request=GetCapabilities" },
      { product: "wms/customers/fmi/products/temperature.json", style: "../../x" },
      { product: "wms/customers/fmi/products/variants.json", variant: "http://evil/wms?" },
      { product: "wms/customers/fmi/products/temperature.json", time: "2008-08-05T12:00:00Z\r\nHost: evil" },
      { product: "wms/customers/fmi/products/temperature.json", time: "now" },
      { product: "wms/customers/fmi/products/temperature.json", elevation: "1e400" },
      { product: "wms/customers/fmi/products/temperature.json", elevation: "850&x=1" },
      { product: "wms/customers/fmi/products/temperature.json", width: "4097" },
      { product: "wms/customers/fmi/products/temperature.json", width: "0" },
      { product: "wms/customers/fmi/products/temperature.json", height: "1.5" },
      { product: "wms/customers/fmi/products/temperature.json", format: "cnf" },
    ];
    for (const b of bad) {
      const r = await get(`/api/preview/map?${q(b)}`);
      expect([400, 404]).toContain(r.status);
    }
    expect(renders()).toEqual([]);
    // repeated parameters are refused too
    const r = await get(`/api/preview/map?product=${encodeURIComponent("dali/customers/fmi/products/d.json")}&time=2008-08-05T12:00:00Z&time=x`);
    expect(r.status).toBe(400);
    expect(seen.every((s) => s.path === "/wms" || s.path === "/dali")).toBe(true);
  });
});

describe("preview legend", () => {
  it("GetLegendGraphic for the layer; 404 when the server has none", async () => {
    let r = await get(`/api/preview/legend?${q({ product: "wms/customers/fmi/products/proj.json", style: "night" })}`);
    expect(r.status).toBe(200);
    expect(renders()[0]).toEqual({
      path: "/wms",
      query: { service: "WMS", request: "GetLegendGraphic", version: "1.3.0", sld_version: "1.1.0", layer: "fmi:proj", style: "night", format: "image/png" },
    });
    answer = (_s, reply) => reply.code(400).type("text/xml").send("<ServiceExceptionReport><ServiceException>No legend</ServiceException></ServiceExceptionReport>");
    r = await get(`/api/preview/legend?${q({ product: "wms/customers/fmi/products/temperature.json" })}`);
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ error: "no-legend", status: 400, text: "No legend" });
    answer = (_s, reply) => reply.code(500).send("internal failure");
    r = await get(`/api/preview/legend?${q({ product: "wms/customers/fmi/products/temperature.json" })}`);
    expect(r.status).toBe(502);
    expect(r.body).toEqual({ error: "server", status: 500, text: "internal failure" });
    r = await get(`/api/preview/legend?${q({ product: "dali/customers/fmi/products/d.json" })}`);
    expect(r.status).toBe(404);
  });
});

describe("preview options", () => {
  it("options listed/unlisted", async () => {
    const before = capsFetches;
    let r = await get(`/api/preview/options?${q({ product: "wms/customers/fmi/products/temperature.json" })}`);
    expect(r.status).toBe(200);
    // "warm" is listed by the server but not a style of the product: left out, with a note
    expect(r.body as PreviewOptionsDto).toEqual({
      listed: true,
      times: ["2008-08-05T03:00:00Z", "2008-08-05T04:00:00Z", "2008-08-05T05:00:00Z", "2008-08-05T06:00:00Z"],
      defaultTime: "2008-08-05T05:00:00Z",
      elevations: [1000, 850, 500],
      styles: [{ name: "default", title: "Default style" }],
      note: "The server also lists style warm, not found in the product as the editor reads it; left out.",
      sizeControls: true,
      stages: [1, 2, 3, 4],
      area: [-1000, 6000000, 5000000, 12000000],
      compare: new URL(upUrl).host,
    });
    r = await get(`/api/preview/options?${q({ product: "wms/customers/fmi/products/variants.json", variant: "fmi:v1" })}`);
    expect(r.body).toMatchObject({ listed: true, times: ["2008-08-05T00:00:00Z", "2008-08-05T06:00:00Z"], defaultTime: "2008-08-05T06:00:00Z", elevations: [1000, 850, 500], stages: [4] });
    r = await get(`/api/preview/options?${q({ product: "wms/customers/fmi/products/variants.json", variant: "fmi:v2" })}`);
    expect(r.body).toEqual({
      listed: false,
      note: "New layers appear in the server's capabilities about 30 s after saving; enter a time by hand meanwhile.",
      sizeControls: true,
      stages: [4],
      area: expect.any(Array),
      compare: new URL(upUrl).host,
    });
    r = await get(`/api/preview/options?${q({ product: "wms/customers/fmi/products/proj.json" })}`);
    expect(r.body).toMatchObject({ listed: false, styles: [{ name: "night" }] });
    // one GetCapabilities for all of these (cached 30 s)
    expect(capsFetches - before).toBeLessThanOrEqual(1);
    r = await get(`/api/preview/options?${q({ product: "dali/customers/fmi/products/d.json" })}`);
    expect(r.body).toMatchObject({ listed: false, sizeControls: false, stages: [1, 2, 3, 4] });
    expect(r.body.note).toMatch(/Dali/);
  });
});

describe("display backgrounds and foregrounds", () => {
  it("lists the server's OSM basemap styles (with their labels) and all its layers", async () => {
    const r = await get("/api/preview/basemaps");
    expect(r.status).toBe(200);
    const dto = r.body as PreviewBasemapsDto;
    expect(dto.styles).toEqual([
      { style: "meteo-light", title: "Meteo light", base: "basemap:osm:meteo-light", labels: "basemap:osm-labels:meteo-light" },
      { style: "meteo-dark", title: "meteo-dark", base: "basemap:osm:meteo-dark" },
    ]);
    expect(dto.layers.map((l) => l.name)).toEqual(["basemap:osm-labels:meteo-light", "basemap:osm:meteo-dark", "basemap:osm:meteo-light", "fmi:temperature", "fmi:v1"]);
    expect(dto.layers.find((l) => l.name === "fmi:temperature")).toEqual({ name: "fmi:temperature", title: "Temperature & more", styles: ["default", "warm"], time: true });
    expect(dto.layers.find((l) => l.name === "basemap:osm:meteo-light")).toEqual({ name: "basemap:osm:meteo-light", title: "Meteo light", styles: ["default"] });
  });

  it("basemap: a plain transparent GetMap of a listed layer for the tile's box", async () => {
    const r = await get(`/api/preview/basemap?${q({ layer: "basemap:osm:meteo-light", bbox: "0,0,1000,1000", width: "512", height: "512", time: "2008-08-05T03:00:00Z", style: "default" })}`);
    expect(r.status).toBe(200);
    expect(r.type).toBe("image/png");
    const s = seen.find((x) => x.query.request === "GetMap")!;
    expect(s.query).toMatchObject({ layers: "basemap:osm:meteo-light", styles: "default", crs: "EPSG:3857", bbox: "0,0,1000,1000", width: "512", height: "512", format: "image/png", transparent: "true" });
    // a layer without times gets none, though the map's time was sent
    expect(s.query.time).toBeUndefined();
    seen.length = 0;
    const other = await get(`/api/preview/basemap?${q({ layer: "fmi:temperature", bbox: "0,0,1000,1000", time: "2008-08-05T04:00:00Z" })}`);
    expect(other.status).toBe(200);
    expect(seen.find((x) => x.query.request === "GetMap")!.query.time).toBe("2008-08-05T04:00:00Z");
    // a time the layer does not list: its own default
    seen.length = 0;
    await get(`/api/preview/basemap?${q({ layer: "fmi:temperature", bbox: "0,0,1000,1000", time: "2020-01-01T00:00:00Z" })}`);
    expect(seen.find((x) => x.query.request === "GetMap")!.query.time).toBeUndefined();
  });

  it("basemap: refuses layers and styles the server does not list (no open proxy), and passes on the server's failure", async () => {
    let r = await get(`/api/preview/basemap?${q({ layer: "evil:layer", bbox: "0,0,1,1" })}`);
    expect(r.status).toBe(404);
    r = await get(`/api/preview/basemap?${q({ layer: "fmi:temperature", style: "nope", bbox: "0,0,1,1" })}`);
    expect(r.status).toBe(400);
    r = await get(`/api/preview/basemap?${q({ layer: "fmi:temperature" })}`);
    expect(r.status).toBe(400);
    r = await get(`/api/preview/basemap?${q({ layer: "fmi:temperature", bbox: "0,0,1,1", width: "99999" })}`);
    expect(r.status).toBe(400);
    expect(seen.filter((s) => s.query.request === "GetMap")).toEqual([]);
    answer = (_s, reply) => reply.code(400).type("text/xml").send("<ServiceExceptionReport><ServiceException>Layer broken</ServiceException></ServiceExceptionReport>");
    r = await get(`/api/preview/basemap?${q({ layer: "fmi:temperature", bbox: "0,0,1,1" })}`);
    expect(r.status).toBe(502);
    expect(r.body).toEqual({ error: "server", status: 400, text: "Layer broken" });
  });

  it("without a server: 503 no-server", async () => {
    expect((await get("/api/preview/basemaps", offBase)).status).toBe(503);
    expect((await get(`/api/preview/basemap?${q({ layer: "x", bbox: "0,0,1,1" })}`, offBase)).status).toBe(503);
  });

  it("basemapStyles: in the server's order, labels only when present", () => {
    expect(basemapStyles([{ name: "basemap:osm-labels:a" }, { name: "basemap:osm:b", title: "B" }, { name: "basemap:osm:a" }, { name: "other" }])).toEqual([
      { style: "b", title: "B", base: "basemap:osm:b" },
      { style: "a", title: "a", base: "basemap:osm:a", labels: "basemap:osm-labels:a" },
    ]);
    expect(basemapStyles([{ name: "fmi:x" }])).toEqual([]);
  });
});

describe("preview compare", () => {
  it("server=compare sends the same request to the comparison server; anything else is refused", async () => {
    const p = { product: "wms/customers/fmi/products/temperature.json", bbox: "0,0,8000,6000", width: "800", height: "600", time: "2008-08-05T12:00:00Z" };
    let r = await get(`/api/preview/map?${q({ ...p, server: "compare" })}`);
    expect(r.status).toBe(200);
    expect(renders().map((x) => x.path)).toEqual(["/prod/wms"]);
    expect(renders()[0]!.query).toMatchObject({ request: "GetMap", layers: "fmi:temperature", bbox: "0,0,8000,6000", time: "2008-08-05T12:00:00Z" });
    r = await get(`/api/preview/map?${q({ ...p, server: "http://elsewhere" })}`);
    expect(r.status).toBe(400);
    r = await get(`/api/preview/options?${q({ product: p.product, server: "compare" })}`);
    expect(r.body.compare).toBeUndefined();
  });

  it("without --compare: refused", async () => {
    const r = await get(`/api/preview/map?${q({ product: "wms/customers/fmi/products/temperature.json", server: "compare" })}`, offBase);
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/--compare/);
  });
});

describe("preview featureinfo", () => {
  it("GetFeatureInfo at a pixel of the box, as JSON; a pixel outside the map and a missing box refused; a non-JSON answer an error", async () => {
    answer = (_s, reply) => reply.type("application/json").send('{"time":"20080805T120000","features":{"T":1.5}}');
    const p = { product: "wms/customers/fmi/products/temperature.json", bbox: "0,0,8000,6000", width: "800", height: "600", i: "10", j: "20", time: "2008-08-05T12:00:00Z" };
    let r = await get(`/api/preview/featureinfo?${q(p)}`);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ info: { time: "20080805T120000", features: { T: 1.5 } } });
    expect(renders()[0]!.query).toMatchObject({ request: "GetFeatureInfo", layers: "fmi:temperature", query_layers: "fmi:temperature", crs: "EPSG:3857",
      bbox: "0,0,8000,6000", i: "10", j: "20", info_format: "application/json", format: "image/png", time: "2008-08-05T12:00:00Z" });
    r = await get(`/api/preview/featureinfo?${q({ ...p, i: "800" })}`);
    expect(r.status).toBe(400);
    const { bbox: _b, ...noBox } = p;
    expect((await get(`/api/preview/featureinfo?${q(noBox)}`)).status).toBe(400);
    answer = (_s, reply) => reply.type("text/xml").send("<ServiceExceptionReport/>");
    expect((await get(`/api/preview/featureinfo?${q(p)}`)).status).toBe(502);
  });
});

describe("preview capabilities", () => {
  it("the layer as advertised, with the inherited dimensions, and the checks; unlisted: a note", async () => {
    let r = await get(`/api/preview/capabilities?${q({ product: "wms/customers/fmi/products/temperature.json" })}`);
    expect(r.status).toBe(200);
    const d = r.body as PreviewCapabilitiesDto;
    expect(d.listed).toBe(true);
    expect(d.layer).toMatchObject({ name: "fmi:temperature", title: "Temperature & more", queryable: true, keywords: [],
      dimensions: [{ name: "elevation", units: "hPa", count: 3, first: "1000", last: "500" }, { name: "time", units: "ISO8601", default: "2008-08-05T05:00:00Z", count: 4, first: "2008-08-05T03:00:00Z", last: "2008-08-05T06:00:00Z" }],
      styles: [{ name: "default", title: "Default style" }, { name: "warm", title: "Warm <colours>" }] });
    expect(d.checks.map((c) => c.text)).toEqual(expect.arrayContaining(["EPSG:3857 is not offered: web map clients use it.", "Style default has no legend (LegendURL): set legend_url_layer, or the server's legend settings."]));
    r = await get(`/api/preview/capabilities?${q({ product: "wms/customers/fmi/products/variants.json", variant: "fmi:v2" })}`);
    expect(r.body).toMatchObject({ listed: false, checks: [] });
    expect((r.body as PreviewCapabilitiesDto).note).toMatch(/30 s/);
    r = await get(`/api/preview/capabilities?${q({ product: "dali/customers/fmi/products/d.json" })}`);
    expect(r.status).toBe(400);
  });
});

describe("unlisted layer note", () => {
  const o = { product: "wms/customers/fmi/products/a.json", layer: "fmi:a" };
  it("a recently saved file: wait; an older one: not published, with the engines hint when managed", () => {
    expect(unlistedNote({ ...o, ageMs: 5_000, managed: true })).toBe(UNLISTED_NOTE);
    expect(unlistedNote({ ...o, ageMs: 5_000, managed: false })).toBe(UNLISTED_NOTE);
    expect(unlistedNote({ ...o, ageMs: 60_000, managed: true })).toBe(UNPUBLISHED_NOTE_MANAGED);
    expect(UNPUBLISHED_NOTE_MANAGED).toMatch(/did not publish.*--smartmet-engines <dir> or use --smartmet <url>/);
    expect(unlistedNote({ ...o, ageMs: 60_000, managed: false })).toBe(UNPUBLISHED_NOTE_EXTERNAL);
    expect(unlistedNote({ ...o, ageMs: undefined, managed: true })).toBe(UNPUBLISHED_NOTE_MANAGED);
  });
  it("the managed server's error lines: naming the product, not published at once; others, a hint after the wait", () => {
    const named = [`Failed to create WMS layer! <checkout>/${o.product}`];
    expect(unlistedNote({ ...o, ageMs: 5_000, managed: true, errors: named })).toBe(UNPUBLISHED_NOTE_MANAGED);
    const other = ["Unknown producer config 'pal' requested"];
    const n = unlistedNote({ ...o, ageMs: 5_000, managed: true, errors: other });
    expect(n.startsWith(UNLISTED_NOTE)).toBe(true);
    expect(n).toMatch(/Unknown producer config 'pal'.*--smartmet-engines/);
    expect(unlistedNote({ ...o, ageMs: 5_000, managed: true, errors: ["some other trouble"] })).toBe(UNLISTED_NOTE);
  });
  it("options of an unlisted layer whose file is older than 40 s say it was not published", async () => {
    const f = join(fx.conf, "wms/customers/fmi/products/proj.json");
    const old = (Date.now() - 120_000) / 1000;
    utimesSync(f, old, old);
    try {
      const r = await get(`/api/preview/options?${q({ product: "wms/customers/fmi/products/proj.json" })}`);
      expect(r.body).toMatchObject({ listed: false, note: UNPUBLISHED_NOTE_EXTERNAL });
      expect(r.body.note).not.toMatch(/30 s/);
    } finally {
      const now = Date.now() / 1000;
      utimesSync(f, now, now);
    }
  });
});

describe("preview cnf", () => {
  it("cnf comparison equal and different (dali)", async () => {
    answer = (_s, reply) => reply.type("application/json").send('// a comment\n{ "views" : [], "title" : "Dali" }\n');
    let r = await get(`/api/preview/cnf?${q({ product: "dali/customers/fmi/products/d.json", stage: "4" })}`);
    expect(r.status).toBe(200);
    expect(renders()[0]).toEqual({ path: "/dali", query: { customer: "fmi", product: "d", type: "cnf", stage: "4" } });
    let dto = r.body as PreviewCnfDto;
    expect(dto).toMatchObject({ equal: true, stage: 4, core: { title: "Dali", views: [] }, server: { title: "Dali", views: [] }, differences: [] });

    answer = (_s, reply) => reply.type("application/json").send('{ "views" : [], "title" : "Other", "extra": 1 }');
    r = await get(`/api/preview/cnf?${q({ product: "dali/customers/fmi/products/d.json", stage: "1" })}`);
    dto = r.body as PreviewCnfDto;
    expect(dto.equal).toBe(false);
    expect(dto.differences).toEqual([
      { path: ["extra"], server: 1 },
      { path: ["title"], server: "Other", core: "Dali" },
    ]);
  });

  it("wms cnf: stage mapping, margins ignored", async () => {
    const core = { title: "Temperature", views: [{ layers: [{ layer_type: "isoband", parameter: "Temperature", css: "temp.css" }] }] };
    answer = (_s, reply) => reply.type("application/json").send(JSON.stringify({ ...core, xmargin: 10, ymargin: 10 }));
    const r = await get(`/api/preview/cnf?${q({ product: "wms/customers/fmi/products/temperature.json" })}`);
    expect(r.status).toBe(200);
    const dto = r.body as PreviewCnfDto;
    expect(dto).toMatchObject({ equal: true, stage: 4, core });
    expect(dto.notes?.join(" ")).toMatch(/margin/);
    expect(renders()[0].query).toMatchObject({ request: "GetMap", layers: "fmi:temperature", format: "cnf", stage: "3", styles: "" });

    seen.length = 0;
    await get(`/api/preview/cnf?${q({ product: "wms/customers/fmi/products/temperature.json", stage: "2" })}`);
    expect(renders()[0].query.stage).toBe("1");
  });

  it("a WMS product with variants compares only at stage 4", async () => {
    answer = (_s, reply) => reply.type("application/json").send("{}");
    for (const stage of ["1", "2", "3"]) {
      const r = await get(`/api/preview/cnf?${q({ product: "wms/customers/fmi/products/variants.json", variant: "fmi:v1", stage })}`);
      expect(r.status).toBe(400);
      expect(r.body.error).toMatch(/only at stage 4/);
    }
    expect(renders()).toEqual([]);
    const r = await get(`/api/preview/cnf?${q({ product: "wms/customers/fmi/products/variants.json", variant: "fmi:v1" })}`);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ stage: 4, stages: [4] });
    expect(renders()[0].query).toMatchObject({ layers: "fmi:v1", stage: "3" });
  });

  it("bad stage, unparsable server json", async () => {
    let r = await get(`/api/preview/cnf?${q({ product: "dali/customers/fmi/products/d.json", stage: "5" })}`);
    expect(r.status).toBe(400);
    answer = (_s, reply) => reply.type("application/json").send("{ nope");
    r = await get(`/api/preview/cnf?${q({ product: "dali/customers/fmi/products/d.json" })}`);
    expect(r.status).toBe(502);
  });
});

describe("capabilities parsing", () => {
  it("inherits dimensions, expands intervals, caps the list", () => {
    const caps = parseCapabilities(CAPS);
    expect(caps.get("fmi:temperature")?.bbox3857).toEqual([-1000, 6000000, 5000000, 12000000]);
    const many = parseCapabilities(
      '<WMS_Capabilities><Capability><Layer><Name>a</Name><Dimension name="time">2000-01-01T00:00:00Z/2001-01-01T00:00:00Z/PT1M</Dimension></Layer></Capability></WMS_Capabilities>',
    );
    const t = many.get("a")!.times!;
    expect(t.length).toBe(1000);
    expect(t[t.length - 1]).toBe("2001-01-01T00:00:00Z");
  });
});

// Opt-in (SMARTMETD_REAL=1): the managed smartmetd on a copy of the fixture with two products the test
// data can render (a text-only Dali product, a WMS isoband layer on ecmwf_eurooppa_pinta, 2008).
const TEXT_PRODUCT = JSON.stringify({
  width: 200,
  height: 100,
  title: "Text",
  producer: "pal_skandinavia",
  views: [{ qid: "v1-", layers: [{ layer_type: "tag", tag: "text", cdata: "preview", attributes: { x: 50, y: 50 } }] }],
});
const PRECIP_PRODUCT = JSON.stringify({
  title: "Precipitation",
  projection: {},
  styles: [{ name: "plain", title: "Plain", layers: [{ qid: "l1", attributes: { fill: "blue" } }] }],
  views: [
    {
      producer: "ecmwf_eurooppa_pinta",
      qid: "v1",
      layers: [{ qid: "l1", layer_type: "isoband", parameter: "Precipitation1h", isobands: [{ qid: "a", lolimit: 0.1, hilimit: 100, attributes: { fill: "red" } }] }],
    },
  ],
});

describe.runIf(process.env.SMARTMETD_REAL === "1")("real smartmetd preview", () => {
  it("map, options and cnf through the managed server", async () => {
    const real = writeFixture();
    real.write("dali/customers/fmi/products/text.json", TEXT_PRODUCT + "\n");
    real.write("wms/customers/fmi/products/precip.json", PRECIP_PRODUCT + "\n");
    // WMS layers need the legend templates (Layer::setCustomer)
    for (const t of ["symbol", "isoband", "isoline"]) real.write(`wms/legends/templates/${t}.json`, "{}\n");
    const m = new SmartmetManager({ mode: "managed", conf: real.conf }, { readyTimeoutMs: 120_000 });
    let p = 0;
    const { app: a } = await createApp({ conf: real.conf, token, port: () => p, watch: false, smartmet: m });
    try {
      await a.listen({ host: "127.0.0.1", port: 0 });
      p = (a.server.address() as AddressInfo).port;
      const b = `http://127.0.0.1:${p}`;
      await m.start();
      expect(m.status().state).toBe("ready");
      const isPng = (r: { status: number; type: string | null; bytes: Buffer }) => {
        expect(r.status).toBe(200);
        expect(r.type).toBe("image/png");
        expect(r.bytes.subarray(0, 4).toString("latin1")).toBe("\x89PNG");
      };

      const dali = "dali/customers/fmi/products/text.json";
      isPng(await get(`/api/preview/map?${q({ product: dali, time: "2008-08-05T12:00:00Z" })}`, b));
      for (const stage of ["1", "3", "4"]) expect((await get(`/api/preview/cnf?${q({ product: dali, stage })}`, b)).body).toMatchObject({ equal: true });

      const wms = "wms/customers/fmi/products/precip.json";
      const opts = (await get(`/api/preview/options?${q({ product: wms })}`, b)).body as PreviewOptionsDto;
      expect(opts).toMatchObject({ listed: true, styles: [{ name: "default" }, { name: "plain", title: "Plain" }] });
      expect(opts.times).toContain("2008-08-05T12:00:00Z");
      isPng(await get(`/api/preview/map?${q({ product: wms, style: "plain", time: "2008-08-05T12:00:00Z", width: "300", height: "200" })}`, b));
      for (const stage of ["1", "2", "3", "4"]) expect((await get(`/api/preview/cnf?${q({ product: wms, stage })}`, b)).body).toMatchObject({ equal: true });

      // a server error, with the checkout path hidden
      const bad = await get(`/api/preview/map?${q({ product: "wms/customers/fmi/products/variants.json", time: "2008-08-05T12:00:00Z" })}`, b);
      expect(bad.status).toBe(502);
      expect(bad.body.text).not.toBe("");
      expect(JSON.stringify(bad.body)).not.toContain(real.conf);
    } finally {
      await a.close();
      real.cleanup();
    }
  }, 180_000);
});

describe("capabilities cache", () => {
  /** A fresh app (own cache) on the fake upstream. */
  async function freshApp(preview: { timeoutMs?: number; capsTtlMs?: number; capsBudgetMs?: number }) {
    let p = 0;
    const { app: a } = await createApp({ conf: fx.conf, token, port: () => p, watch: false, smartmet: new SmartmetManager({ mode: "external", url: upUrl }), preview });
    await a.listen({ host: "127.0.0.1", port: 0 });
    p = (a.server.address() as AddressInfo).port;
    return { a, b: `http://127.0.0.1:${p}` };
  }
  const options = (b: string) => get(`/api/preview/options?${q({ product: "wms/customers/fmi/products/temperature.json" })}`, b);

  it("basemap tiles use the last listing while an expired one is asked again", async () => {
    const { a, b } = await freshApp({ capsTtlMs: 200 });
    try {
      const tile = () => get(`/api/preview/basemap?${q({ layer: "fmi:temperature", bbox: "0,0,1,1" })}`, b);
      expect((await tile()).status).toBe(200);
      await new Promise((res) => setTimeout(res, 250));
      capsDelayMs = 1000;
      const before = capsFetches;
      const t0 = Date.now();
      expect((await tile()).status).toBe(200);
      expect(Date.now() - t0).toBeLessThan(800); // did not wait for the slow GetCapabilities
      expect(capsFetches - before).toBeGreaterThanOrEqual(1); // asked again meanwhile
    } finally {
      capsDelayMs = 0;
      await a.close();
    }
  });

  it("a failure is reused for 5 s from when it completed", async () => {
    const { a, b } = await freshApp({ timeoutMs: 300 });
    try {
      capsDelayMs = 1000;
      const before = capsFetches;
      let r = await options(b);
      expect(r.status).toBe(502);
      expect(r.body).toMatchObject({ status: 0 });
      r = await options(b);
      expect(r.status).toBe(502);
      expect(capsFetches - before).toBe(1);
    } finally {
      capsDelayMs = 0;
      await a.close();
    }
  });

  it("a success is reused for the TTL from when it completed", async () => {
    const { a, b } = await freshApp({ capsTtlMs: 400 });
    try {
      capsDelayMs = 600;
      const before = capsFetches;
      expect((await options(b)).body).toMatchObject({ listed: true });
      // 600 ms after the fetch started, but just after it completed: still cached
      expect((await options(b)).body).toMatchObject({ listed: true });
      expect(capsFetches - before).toBe(1);
      capsDelayMs = 0;
      await new Promise((res) => setTimeout(res, 450));
      await options(b);
      expect(capsFetches - before).toBe(2);
    } finally {
      capsDelayMs = 0;
      await a.close();
    }
  });

  it("a map waits for the capabilities at most the budget; cnf never fetches them", async () => {
    const { a, b } = await freshApp({ capsBudgetMs: 100 });
    try {
      capsDelayMs = 800;
      const before = capsFetches;
      const t0 = Date.now();
      const r = await get(`/api/preview/map?${q({ product: "wms/customers/fmi/products/proj.json", width: "200", height: "100" })}`, b);
      expect(r.status).toBe(200);
      expect(Date.now() - t0).toBeLessThan(700);
      expect(renders().at(-1)!.query.bbox).toBe("0,0,2000,1000");
      expect(capsFetches - before).toBe(1);
    } finally {
      capsDelayMs = 0;
      await a.close();
    }
    const { a: a2, b: b2 } = await freshApp({});
    try {
      const before = capsFetches;
      answer = (_s, reply) => reply.type("application/json").send("{}");
      const r = await get(`/api/preview/cnf?${q({ product: "wms/customers/fmi/products/temperature.json" })}`, b2);
      expect(r.status).toBe(200);
      expect(capsFetches - before).toBe(0);
      expect(renders().at(-1)!.query.bbox).toBe("-3250000,4000000,6750000,11500000");
    } finally {
      await a2.close();
    }
  });
});

describe("press thumbnails", () => {
  const press = (name: string) => {
    fx.write(`dali/customers/fmi/products/thumb/${name}.json`, JSON.stringify({ title: name, press: { page: { width: 100, height: 100 } }, views: [] }) + "\n");
    return `dali/customers/fmi/products/thumb/${name}.json`;
  };
  const thumb = (q: Record<string, string>, b = base) =>
    fetch(`${b}/api/press/thumbnail?${new URLSearchParams(q).toString()}`, { headers: { authorization: `Bearer ${token}` } });
  const daliCalls = () => seen.filter((x) => x.path === "/dali");

  it("renders a press product once and serves it from the cache", async () => {
    const product = press("once");
    for (let i = 0; i < 2; i++) {
      const r = await thumb({ product, time: "2026-11-20T15:37:00Z" });
      expect(r.status).toBe(200);
      expect(r.headers.get("content-type")).toBe("image/png");
      expect(Buffer.from(await r.arrayBuffer())).toEqual(PNG);
    }
    expect(daliCalls()).toHaveLength(1);
    expect(daliCalls()[0]!.query).toMatchObject({ customer: "fmi", product: "thumb/once", type: "png" });
    expect(daliCalls()[0]!.query.time).toBeDefined();
  });

  it("refresh=1 renders again", async () => {
    const product = press("refresh");
    await thumb({ product });
    await thumb({ product, refresh: "1" });
    expect(daliCalls()).toHaveLength(2);
    expect(daliCalls()[0]!.query.time).toBeUndefined();
  });

  it("an upstream error is answered with its text and not retried for 5 minutes", async () => {
    const product = press("fails");
    answer = (_s, reply) => reply.code(500).type("text/plain").send("No data available for producer 'ecmwf_eurooppa_aalto'");
    const r1 = await thumb({ product });
    expect(r1.status).toBe(502);
    expect(await r1.json()).toMatchObject({ error: "server", status: 500, text: expect.stringContaining("ecmwf_eurooppa_aalto") });
    const r2 = await thumb({ product });
    expect(r2.status).toBe(502);
    expect(daliCalls()).toHaveLength(1);
  });

  it("no answer from the server (a restarting smartmetd) is not remembered", async () => {
    const product = press("dropped");
    answer = (_s, reply) => { reply.raw.destroy(); return reply; };
    expect((await thumb({ product })).status).toBe(502);
    answer = pngAnswer;
    expect((await thumb({ product })).status).toBe(200);
    expect(daliCalls()).toHaveLength(2);
  });

  it("no server: 503 no-server", async () => {
    const r = await thumb({ product: press("off") }, offBase);
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ error: "no-server" });
  });

  it("a WMS product: 400", async () => {
    const r = await thumb({ product: "wms/customers/fmi/products/proj.json" });
    expect(r.status).toBe(400);
  });
});
