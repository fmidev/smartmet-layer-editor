import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, initToken } from "../src/api";

afterEach(() => { vi.unstubAllGlobals(); sessionStorage.clear(); });

describe("api", () => {
  it("token moves from URL to sessionStorage", () => {
    history.replaceState(null, "", "/?token=abc&x=1#/problems");
    expect(initToken(window.location, sessionStorage)).toBe("abc");
    expect(sessionStorage.getItem("smartmet-layer-editor.token")).toBe("abc");
    expect(window.location.search).toBe("?x=1");
    expect(window.location.hash).toBe("#/problems");
    expect(initToken(window.location, sessionStorage)).toBe("abc");
  });

  it("sends the bearer token", async () => {
    sessionStorage.setItem("smartmet-layer-editor.token", "tok");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: 1 })));
    vi.stubGlobal("fetch", fetchMock);
    expect(await api("/api/search", { q: "a b" })).toEqual({ ok: 1 });
    expect(fetchMock).toHaveBeenCalledWith("/api/search?q=a+b", { headers: { Authorization: "Bearer tok" } });
  });

  it("401 gives ApiError with the guidance message", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
    const err = await api("/api/tree").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).message).toBe("Session expired or link incomplete: open the URL printed by smartmet-layer-editor");
  });
});
