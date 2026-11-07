import type { EventDto } from "@tessera/server/dto";

const TOKEN_KEY = "tessera.token";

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
    storage.setItem(TOKEN_KEY, fromUrl);
    params.delete("token");
    const rest = params.toString();
    history.replaceState(null, "", loc.pathname + (rest ? `?${rest}` : "") + loc.hash);
    return fromUrl;
  }
  return storage.getItem(TOKEN_KEY) ?? undefined;
}

const token = (): string => {
  try { return sessionStorage.getItem(TOKEN_KEY) ?? ""; } catch { return ""; }
};

export async function api<T>(path: string, params?: Record<string, string>): Promise<T> {
  const qs = params ? `?${new URLSearchParams(params)}` : "";
  const res = await fetch(path + qs, { headers: { Authorization: `Bearer ${token()}` } });
  if (res.status === 401) throw new ApiError("Session expired or link incomplete: open the URL printed by tessera", 401);
  if (!res.ok) throw new ApiError(`Request failed (${res.status})`, res.status);
  return (await res.json()) as T;
}

/** Subscribes to server events; returns the unsubscribe function. */
export function events(onEvent: (e: EventDto) => void, onConnection?: (connected: boolean) => void): () => void {
  const es = new EventSource(`/api/events?token=${encodeURIComponent(token())}`);
  es.onopen = () => onConnection?.(true);
  es.onerror = () => onConnection?.(false);
  es.onmessage = (m) => {
    try { onEvent(JSON.parse(m.data as string) as EventDto); } catch { /* ignore malformed event */ }
  };
  return () => es.close();
}
