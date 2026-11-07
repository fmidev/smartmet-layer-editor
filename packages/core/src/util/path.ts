/** Collapse runs of slashes into one (a POSIX lookup treats them as one separator). Nothing else. */
export function normPath(p: string): string {
  return p.replace(/\/{2,}/g, "/");
}
