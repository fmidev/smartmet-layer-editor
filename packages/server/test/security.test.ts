import Fastify, { type FastifyInstance } from "fastify";
import * as http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newToken, securityHook } from "../src/security.js";

const token = newToken();
let app: FastifyInstance;
let port: number;
let base: string;

beforeAll(async () => {
  app = Fastify();
  app.addHook("onRequest", securityHook({ token, port: () => port }));
  app.get("/api/ping", async () => ({ ok: true }));
  app.post("/api/ping", async () => ({ ok: "posted" }));
  app.get("/api/events", async () => ({ events: true }));
  app.get("/", async () => "index");
  await app.listen({ host: "127.0.0.1", port: 0 });
  port = (app.server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await app.close();
});

const auth = { authorization: `Bearer ${token}` };

/** Status of a GET with the given headers; node:http, since fetch does not let a caller set Host. */
const rawGet = (path: string, headers: Record<string, string>, setHost = true, method = "GET") =>
  new Promise<number>((resolve, reject) => {
    http
      .request({ host: "127.0.0.1", port, path, headers, setHost, method }, (res) => {
        res.resume();
        resolve(res.statusCode!);
      })
      .on("error", reject)
      .end();
  });

describe("securityHook", () => {
  it("newToken is 32 random bytes, base64url", () => {
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
    expect(newToken()).not.toBe(token);
  });

  it("requires the token on /api", async () => {
    expect((await fetch(`${base}/api/ping`)).status).toBe(401);
    expect((await fetch(`${base}/api/ping`, { headers: { authorization: "Bearer wrong" } })).status).toBe(401);
    expect((await fetch(`${base}/api/ping`, { headers: { authorization: `Bearer ${token}x` } })).status).toBe(401);
    expect((await fetch(`${base}/api/ping`, { headers: { authorization: token } })).status).toBe(401);
    const ok = await fetch(`${base}/api/ping`, { headers: auth });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ ok: true });
    // Unknown /api paths are protected too, also when spelled differently.
    expect((await fetch(`${base}/api/nothing`)).status).toBe(401);
    expect((await fetch(`${base}/%61pi/ping`)).status).toBe(401);
    // Outside /api no token is needed.
    expect((await fetch(`${base}/`)).status).toBe(200);
  });

  it("rejects a foreign Host", async () => {
    expect(await rawGet("/api/ping", { ...auth, host: `evil.example:${port}` })).toBe(403);
    expect(await rawGet("/", { host: `127.0.0.1:${port + 1}` })).toBe(403);
    expect(await rawGet("/", { host: "127.0.0.1" })).toBe(403);
    for (const host of [`LOCALHOST:${port}`, `localhost.:${port}`, `[::1]:${port}`])
      expect(await rawGet("/api/ping", { ...auth, host }), host).toBe(403);
    // Without Host, Node's HTTP server (requireHostHeader) answers 400 before any hook runs.
    expect(await rawGet("/api/ping", auth, false)).toBe(400);
    expect(await rawGet("/", {}, false)).toBe(400);
    expect(await rawGet("/api/ping", { ...auth, host: `localhost:${port}` })).toBe(200);
    expect(await rawGet("/api/ping", { ...auth, host: `127.0.0.1:${port}` })).toBe(200);
  });

  it("rejects a foreign Origin", async () => {
    expect((await fetch(`${base}/api/ping`, { headers: { ...auth, origin: "http://evil.example" } })).status).toBe(403);
    expect((await fetch(`${base}/`, { headers: { origin: "null" } })).status).toBe(403);
    expect((await fetch(`${base}/api/ping`, { headers: { ...auth, origin: `http://localhost:${port}` } })).status).toBe(200);
    expect((await fetch(`${base}/api/ping`, { headers: { ...auth, origin: base } })).status).toBe(200);
  });

  it("rejects cross-site fetches on /api only", async () => {
    expect((await fetch(`${base}/api/ping`, { headers: { ...auth, "sec-fetch-site": "cross-site" } })).status).toBe(403);
    expect((await fetch(`${base}/%61pi/ping`, { headers: { ...auth, "sec-fetch-site": "cross-site" } })).status).toBe(403);
    // Opening the UI from a link elsewhere is a cross-site top-level navigation (no Origin on GET).
    const page = await fetch(`${base}/`, { headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" } });
    expect(page.status).toBe(200);
    expect(await page.text()).toBe("index");
    expect((await fetch(`${base}/api/ping`, { headers: { ...auth, "sec-fetch-site": "same-origin" } })).status).toBe(200);
  });

  it("allows only GET, HEAD and JSON POST on /api", async () => {
    expect((await fetch(`${base}/api/ping`, { method: "POST", headers: auth })).status).toBe(415);
    expect((await fetch(`${base}/api/ping`, { method: "POST", headers: { ...auth, "content-type": "text/plain" }, body: "{}" })).status).toBe(415);
    expect((await fetch(`${base}/api/ping`, { method: "POST", headers: { ...auth, "content-type": "multipart/form-data; boundary=x" }, body: "--x--" })).status).toBe(415);
    expect((await fetch(`${base}/api/ping`, { method: "POST", headers: { ...auth, "content-type": "application/json; charset=utf-8" }, body: "{}" })).status).toBe(200);
    expect((await fetch(`${base}/api/ping`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(401);
    expect((await fetch(`${base}/api/ping`, { method: "PUT", headers: auth })).status).toBe(405);
    expect((await fetch(`${base}/api/ping`, { method: "DELETE", headers: auth })).status).toBe(405);
    expect((await fetch(`${base}/api/ping`, { method: "HEAD", headers: auth })).status).toBe(200);
    expect((await fetch(`${base}/api/ping`, { method: "HEAD" })).status).toBe(401);
  });

  it("accepts the token as a query parameter only on /api/events", async () => {
    expect((await fetch(`${base}/api/events?token=${token}`)).status).toBe(200);
    expect((await fetch(`${base}/api/events?token=wrong`)).status).toBe(401);
    expect((await fetch(`${base}/api/ping?token=${token}`)).status).toBe(401);
  });

  it("sets the security headers and no CORS headers", async () => {
    for (const r of [
      await fetch(`${base}/api/ping`, { headers: auth }),
      await fetch(`${base}/api/ping`),
      await fetch(`${base}/`, { headers: { origin: "http://evil.example" } }),
      await fetch(`${base}/missing`),
    ]) {
      expect(r.headers.get("content-security-policy")).toBe("default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'");
      expect(r.headers.get("x-frame-options")).toBe("DENY");
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("referrer-policy")).toBe("no-referrer");
      expect([...r.headers.keys()].filter((k) => k.startsWith("access-control-"))).toEqual([]);
    }
  });

  it("listens on 127.0.0.1", () => {
    expect((app.server.address() as AddressInfo).address).toBe("127.0.0.1");
  });
});
