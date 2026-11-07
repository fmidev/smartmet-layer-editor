import type { Issue } from "../types.js";

/** Drop repeated issues (e.g. collect_qids runs in both substitution phases). Keeps the first. */
export function dedupeIssues(issues: Issue[]): Issue[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    const k = JSON.stringify([i.code, i.severity, i.file, i.path, i.message]);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
