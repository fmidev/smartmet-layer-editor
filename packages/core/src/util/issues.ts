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

/**
 * Drop issues repeated at the same location: one per (code, file, path), the first kept (the
 * same problem reached through several variants, includes or styles). An issue without a path
 * (e.g. one about a CSS file) has no location to tell it apart, so its message is part of the key.
 */
export function dedupeIssuesByLocation(issues: Issue[]): Issue[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    const k = JSON.stringify([i.code, i.file, i.path ?? { message: i.message }]);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
