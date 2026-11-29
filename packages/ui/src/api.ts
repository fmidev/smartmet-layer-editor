import type { EventDto, ScaleDto, ScaleTarget, StylesDto } from "@smartmet-layer-editor/server/dto";

const TOKEN_KEY = "smartmet-layer-editor.token";
let memoryToken = "";

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ApiError";
  }
}

/** Takes `?token=` from the URL into storage (and out of the visible URL), else reads the stored one. */
export function initToken(loc: Location, storage: Storage): string | undefined {
  const params = new URLSearchParams(loc.search);
  const fromUrl = params.get("token");
  if (fromUrl) {
    memoryToken = fromUrl;
    try { storage.setItem(TOKEN_KEY, fromUrl); } catch { /* kept in memory */ }
    params.delete("token");
    const rest = params.toString();
    history.replaceState(null, "", loc.pathname + (rest ? `?${rest}` : "") + loc.hash);
    return fromUrl;
  }
  try { memoryToken = storage.getItem(TOKEN_KEY) ?? memoryToken; } catch { /* use memory */ }
  return memoryToken || undefined;
}

const token = (): string => {
  try { return sessionStorage.getItem(TOKEN_KEY) ?? memoryToken; } catch { return memoryToken; }
};

export async function api<T>(path: string, params?: Record<string, string>): Promise<T> {
  const qs = params ? `?${new URLSearchParams(params)}` : "";
  const res = await fetch(path + qs, { headers: { Authorization: `Bearer ${token()}` } });
  if (res.status === 401) throw new ApiError("Session expired or link incomplete: open the URL printed by smartmet-layer-editor", 401);
  if (!res.ok) throw new ApiError(`Request failed (${res.status})`, res.status);
  return (await res.json()) as T;
}

/**
 * POST with a JSON body. Resolves with the status and parsed body for any HTTP answer (the callers
 * tell 409/422 apart); throws ApiError on 401 and on a non-JSON error answer.
 */
export async function post<T>(path: string, body: unknown): Promise<{ status: number; body: T }> {
  const res = await fetch(path, {
    method: "POST",
    headers: { Authorization: `Bearer ${token()}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.status === 401) throw new ApiError("Session expired or link incomplete: open the URL printed by smartmet-layer-editor", 401);
  let parsed: unknown;
  try { parsed = await res.json(); } catch { throw new ApiError(`Request failed (${res.status})`, res.status); }
  return { status: res.status, body: parsed as T };
}

/** Subscribes to server events; returns the unsubscribe function. */
export type Connection = "open" | "reconnecting" | "closed";

export function events(onEvent: (e: EventDto) => void, onConnection?: (c: Connection) => void): () => void {
  const es = new EventSource(`/api/events?token=${encodeURIComponent(token())}`);
  es.onopen = () => onConnection?.("open");
  es.onerror = () => onConnection?.(es.readyState === EventSource.CLOSED ? "closed" : "reconnecting");
  es.onmessage = (m) => {
    try { onEvent(JSON.parse(m.data as string) as EventDto); } catch { /* ignore malformed event */ }
  };
  return () => es.close();
}

/** GET /api/scale for a product layer or a layer file. */
export function fetchScale(t: ScaleTarget): Promise<ScaleDto> {
  const params: Record<string, string> = "layer" in t
    ? { product: t.product, layer: JSON.stringify(t.layer), ...(t.variant !== undefined ? { variant: String(t.variant) } : {}) }
    : { file: t.file, ...(t.product !== undefined ? { product: t.product } : {}) };
  return api<ScaleDto>("/api/scale", params);
}

/** GET /api/styles: the product's styles with their overrides matched to base layers. */
export const fetchStyles = (product: string): Promise<StylesDto> => api<StylesDto>("/api/styles", { product });

/** A GET answer: the value of a 2xx, else the status and the parsed JSON error body (undefined if none). */
export type Fetched<T> = { ok: true; value: T; /** the answer's headers (absent in tests that do not need them) */ headers?: Headers } | { ok: false; status: number; body: unknown };

async function getRaw<T>(path: string, params: Record<string, string> | undefined, read: (r: Response) => Promise<T>, signal?: AbortSignal): Promise<Fetched<T>> {
  const qs = params ? `?${new URLSearchParams(params)}` : "";
  const res = await fetch(path + qs, { headers: { Authorization: `Bearer ${token()}` }, ...(signal ? { signal } : {}) });
  if (res.status === 401) throw new ApiError("Session expired or link incomplete: open the URL printed by smartmet-layer-editor", 401);
  if (res.ok) return { ok: true, value: await read(res), headers: res.headers };
  let body: unknown;
  try { body = await res.json(); } catch { body = undefined; }
  return { ok: false, status: res.status, body };
}

/** GET with JSON answers, error bodies included (the preview tells 400/404/502/503 apart). */
export const getJson = <T>(path: string, params?: Record<string, string>): Promise<Fetched<T>> =>
  getRaw(path, params, async (r) => (await r.json()) as T);

/** GET of bytes (preview images): show them through URL.createObjectURL, never as a document. */
export const getBlob = (path: string, params?: Record<string, string>, signal?: AbortSignal): Promise<Fetched<Blob>> =>
  getRaw(path, params, (r) => r.blob(), signal);

export const getText = (path: string, params?: Record<string, string>): Promise<Fetched<string>> =>
  getRaw(path, params, (r) => r.text());

// Server events for components below App: App owns the EventSource and republishes each event here,
// and "reconnected" after the stream came back (events may have been missed).
export type ServerEvent = EventDto | { type: "reconnected" };
const eventListeners = new Set<(e: ServerEvent) => void>();
/** Listens to the server events App receives; returns the unsubscribe function. */
export function onServerEvent(fn: (e: ServerEvent) => void): () => void {
  eventListeners.add(fn);
  return () => { eventListeners.delete(fn); };
}
/** Called by App for every server event; a failing listener does not stop the others. */
export const publishServerEvent = (e: ServerEvent): void => {
  for (const fn of [...eventListeners]) {
    try { fn(e); } catch (err) { console.error(err); }
  }
};
