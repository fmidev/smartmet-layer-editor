/** Collapse runs of slashes into one (a POSIX lookup treats them as one separator). Nothing else. */
export function normPath(p: string): string {
  return p.replace(/\/{2,}/g, "/");
}

/**
 * Lexical POSIX normalisation (as path.posix.normalize, browser-safe): repeated slashes collapsed,
 * "." segments dropped and ".." segments resolved against the previous one; a trailing slash is
 * dropped (except for "/"). ".." above the root of an absolute path stays at the root.
 */
export function normalizePath(p: string): string {
  if (p === "") return ".";
  const abs = p.startsWith("/");
  const out: string[] = [];
  for (const s of p.split("/")) {
    if (s === "" || s === ".") continue;
    if (s === "..") {
      if (out.length > 0 && out[out.length - 1] !== "..") out.pop();
      else if (!abs) out.push("..");
    } else out.push(s);
  }
  const j = out.join("/");
  return abs ? "/" + j : j === "" ? "." : j;
}
