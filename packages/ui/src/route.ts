export type ProductMode = "raw" | "resolved" | "styles" | "variants" | "press" | "customise";
const MODES: string[] = ["raw", "styles", "variants", "press", "customise"];

export type Route =
  | { view: "home" }
  | { view: "product"; file: string; layer?: number; mode?: ProductMode; /** raw mode: the product file's line to show */ line?: number }
  | { view: "file"; file: string; line?: number }
  | { view: "problems" }
  /**
   * files/title: preselect the files and the commit message's title (e.g. "Commit this refactoring");
   * handoff: instead of files, a list kept in the page (stashFiles), for lists too long for the URL
   */
  | { view: "git"; files?: string[]; title?: string; handoff?: string }
  | { view: "duplicates" }
  /** maintenance: the locations of a customer's press products */
  | { view: "press-locations"; customer: string }
  /** maintenance: the symbol sets of a customer */
  | { view: "press-symbols"; customer: string }
  /** a new press product, from a template or a blank page (customer: preselected) */
  | { view: "press-new"; customer?: string }
  /** the press products of a customer with previews (customer: preselected) */
  | { view: "press-browse"; customer?: string };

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
  if (head === "duplicates" && rest.length === 0) return { view: "duplicates" };
  if (head === "press-symbols" && rest.length === 1 && /^[\w.-]+$/.test(rest[0]!)) return { view: "press-symbols", customer: rest[0]! };
  if (head === "press-locations" && rest.length === 1 && /^[\w.-]+$/.test(rest[0]!)) return { view: "press-locations", customer: rest[0]! };
  if (head === "press-new" && rest.length === 0) {
    const c = q.get("customer");
    return c !== null && /^[\w.-]+$/.test(c) ? { view: "press-new", customer: c } : { view: "press-new" };
  }
  if (head === "press-browse" && rest.length === 0) {
    const c = q.get("customer");
    return c !== null && /^[\w.-]+$/.test(c) && !/^\.+$/.test(c) ? { view: "press-browse", customer: c } : { view: "press-browse" };
  }
  if (head === "git" && rest.length === 0) {
    const files = q.getAll("file").filter((f) => f !== "");
    const title = q.get("title");
    const handoff = q.get("handoff");
    return {
      view: "git",
      ...(files.length > 0 ? { files } : {}),
      ...(title !== null && title !== "" ? { title } : {}),
      ...(handoff !== null && handoff !== "" ? { handoff } : {}),
    };
  }
  if ((head === "product" || head === "file") && rest.length === 1 && rest[0] !== "") {
    let file: string;
    try { file = decodeURIComponent(rest[0]); } catch { return { view: "home" }; }
    if (head === "file") {
      const line = int(q.get("line"));
      return line === undefined ? { view: "file", file } : { view: "file", file, line };
    }
    const mode = q.get("mode");
    const r: Route = { view: "product", file, mode: mode !== null && MODES.includes(mode) ? (mode as ProductMode) : "resolved" };
    const layer = int(q.get("layer"));
    if (layer !== undefined) r.layer = layer;
    const line = int(q.get("line"));
    if (line !== undefined && r.mode === "raw") r.line = line;
    return r;
  }
  return { view: "home" };
}

export function formatRoute(r: Route): string {
  switch (r.view) {
    case "home": return "#/";
    case "problems": return "#/problems";
    case "duplicates": return "#/duplicates";
    case "press-locations": return `#/press-locations/${r.customer}`;
    case "press-symbols": return `#/press-symbols/${r.customer}`;
    case "press-new": return `#/press-new${r.customer !== undefined ? `?customer=${r.customer}` : ""}`;
    case "press-browse": return `#/press-browse${r.customer !== undefined ? `?customer=${r.customer}` : ""}`;
    case "git": {
      const q = new URLSearchParams();
      for (const f of r.files ?? []) q.append("file", f);
      if (r.handoff !== undefined) q.set("handoff", r.handoff);
      if (r.title !== undefined) q.set("title", r.title);
      const qs = q.toString();
      return `#/git${qs ? `?${qs}` : ""}`;
    }
    case "file": return `#/file/${encodeURIComponent(r.file)}${r.line === undefined ? "" : `?line=${r.line}`}`;
    case "product": {
      const q: string[] = [];
      if (r.layer !== undefined) q.push(`layer=${r.layer}`);
      if (r.mode !== undefined && r.mode !== "resolved") q.push(`mode=${r.mode}`);
      if (r.line !== undefined && r.mode === "raw") q.push(`line=${r.line}`);
      return `#/product/${encodeURIComponent(r.file)}${q.length ? `?${q.join("&")}` : ""}`;
    }
  }
}

/** Longer file lists than this go to the git panel through the page (stashFiles), not the URL. */
export const MAX_URL_FILES = 50;
let stashed: { id: string; files: string[] } | undefined;
let stashSeq = 0;

/** Keeps a file list in the page for a `git` route's `handoff` (only the latest one is kept); returns its id. */
export function stashFiles(files: string[]): string {
  stashed = { id: `${Date.now().toString(36)}-${++stashSeq}`, files: [...files] };
  return stashed.id;
}

/** The list stashFiles kept under `id` (undefined: unknown, e.g. after a reload). */
export function stashedFiles(id: string): string[] | undefined {
  return stashed?.id === id ? stashed.files : undefined;
}

/** The route of a handoff to the git panel: the files in the URL, or kept in the page when there are many. */
export function gitHandoff(files: string[], title?: string): Route {
  const t = title !== undefined ? { title } : {};
  return files.length > MAX_URL_FILES ? { view: "git", handoff: stashFiles(files), ...t } : { view: "git", files, ...t };
}
