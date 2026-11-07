export type Route =
  | { view: "home" }
  | { view: "product"; file: string; layer?: number; mode?: "raw" | "resolved" }
  | { view: "file"; file: string; line?: number }
  | { view: "problems" };

const int = (s: string | null): number | undefined => {
  if (s === null || !/^\d+$/.test(s)) return undefined;
  return Number(s);
};

export function parseRoute(hash: string): Route {
  const m = /^#\/([^?]*)(?:\?(.*))?$/.exec(hash);
  if (!m) return { view: "home" };
  const [head, ...rest] = m[1].split("/");
  const q = new URLSearchParams(m[2] ?? "");
  if (head === "problems" && rest.length === 0) return { view: "problems" };
  if ((head === "product" || head === "file") && rest.length === 1 && rest[0] !== "") {
    let file: string;
    try { file = decodeURIComponent(rest[0]); } catch { return { view: "home" }; }
    if (head === "file") {
      const line = int(q.get("line"));
      return line === undefined ? { view: "file", file } : { view: "file", file, line };
    }
    const r: Route = { view: "product", file, mode: q.get("mode") === "raw" ? "raw" : "resolved" };
    const layer = int(q.get("layer"));
    if (layer !== undefined) r.layer = layer;
    return r;
  }
  return { view: "home" };
}

export function formatRoute(r: Route): string {
  switch (r.view) {
    case "home": return "#/";
    case "problems": return "#/problems";
    case "file": return `#/file/${encodeURIComponent(r.file)}${r.line === undefined ? "" : `?line=${r.line}`}`;
    case "product": {
      const q: string[] = [];
      if (r.layer !== undefined) q.push(`layer=${r.layer}`);
      if (r.mode === "raw") q.push("mode=raw");
      return `#/product/${encodeURIComponent(r.file)}${q.length ? `?${q.join("&")}` : ""}`;
    }
  }
}
