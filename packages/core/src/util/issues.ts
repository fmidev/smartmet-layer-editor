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
 * Drop the same issue reached again (through several variants, includes or styles): one per
 * (code, file, path, message), the first kept. Severity is not part of the key. The message is,
 * so distinct problems at one location (two missing class tokens, two styles aborting at one
 * layer, several unused classes of one CSS file) are all kept.
 */
export function dedupeIssuesByLocation(issues: Issue[]): Issue[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    const k = JSON.stringify([i.code, i.file, i.path, i.message]);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
