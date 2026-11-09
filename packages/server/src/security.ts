// Request security (spec §7.4): the server is local, so every request must be addressed to it
// (Host) and come from its own pages (Origin); every /api call must also not be cross-site
// (Sec-Fetch-Site) and must carry the per-session token. The API takes GET and HEAD, and POST with
// a JSON body only (415 otherwise: an HTML form cannot send one cross-site without a CORS
// preflight, and no CORS header is ever sent).
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest, onRequestHookHandler } from "fastify";

const SECURITY_HEADERS = {
  "content-security-policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-ancestors 'none'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
};

/** A per-session token: 32 random bytes, base64url. */
export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

function tokenEquals(given: string | undefined, token: string): boolean {
  if (given === undefined) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

function decode(p: string): string {
  try {
    return decodeURIComponent(p);
  } catch {
    return p;
  }
}

const isApiPath = (p: string) => /^\/+api(\/|$)/i.test(p);

/** The onRequest hook applied to every request. `port` is the port the server listens on. */
export function securityHook(opts: { token: string; port: () => number }): onRequestHookHandler {
  return async function security(request: FastifyRequest, reply: FastifyReply) {
    reply.headers(SECURITY_HEADERS);
    const port = opts.port();
    const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
    const host = request.headers.host;
    if (host === undefined || !hosts.includes(host)) return reply.code(403).send({ error: "Forbidden host" });
    const origin = request.headers.origin;
    if (origin !== undefined && !hosts.some((h) => origin === `http://${h}`))
      return reply.code(403).send({ error: "Forbidden origin" });

    const q = request.url.indexOf("?");
    const rawPath = q < 0 ? request.url : request.url.slice(0, q);
    const pathname = decode(rawPath);
    // The matched route counts too, so no spelling of an /api path that the router accepts escapes.
    if (!isApiPath(rawPath) && !isApiPath(pathname) && !isApiPath(request.routeOptions.url ?? "")) return;

    // Only the API refuses cross-site requests: the UI page is public and opens from links elsewhere.
    if (request.headers["sec-fetch-site"] === "cross-site") return reply.code(403).send({ error: "Cross-site request" });
    const method = request.method;
    if (method !== "GET" && method !== "HEAD" && method !== "POST") return reply.code(405).send({ error: "Method not allowed" });
    const auth = request.headers.authorization;
    let given = auth?.startsWith("Bearer ") ? auth.slice("Bearer ".length) : undefined;
    if (given === undefined && pathname === "/api/events")
      given = new URLSearchParams(q < 0 ? "" : request.url.slice(q + 1)).get("token") ?? undefined;
    if (!tokenEquals(given, opts.token)) return reply.code(401).send({ error: "Missing or wrong token" });
    if (method === "POST") {
      const type = (request.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
      if (type !== "application/json") return reply.code(415).send({ error: "Content-Type must be application/json" });
    }
  };
}
