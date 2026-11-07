import type { Fs } from "../fs.js";
import { offsetToLine } from "../jsondoc/parse.js";
import type { Issue, Origin } from "../types.js";

/**
 * Drop repeated issues, keeping the first: one per (code, file, path, message). The same issue is
 * reached again when collect_qids runs in both substitution phases, a file is included several
 * times, a template is shared by several variants or styles, or a CSS file serves several layers.
 *
 * The message is part of the key, so distinct problems at one location (two missing class tokens,
 * two styles aborting at one layer, several unused classes of one CSS file) are all kept.
 * Severity is not: every code has one severity for a given message (scale-gap's info / warning
 * follows from the band widths its message names), so a repeat never differs in it. `line` and
 * `offset` follow from file and path and are not part of the key either.
 */
export function dedupeIssues(issues: Issue[]): Issue[] {
  const seen = new Set<string>();
  return issues.filter((i) => {
    const k = JSON.stringify([i.code, i.file, i.path, i.message]);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * The location of an issue about a resolved node: its origin's file and path, and the offset of
 * its value in the file's text when the node was built from parsed text (see withLines).
 */
export function issueAt(n: { origin: Origin }): Pick<Issue, "file" | "path" | "offset"> {
  const o = n.origin;
  return { file: o.file, path: [...o.path], ...(o.offset !== undefined ? { offset: o.offset } : {}) };
}

/**
 * Fill in `line` for the issues that have an `offset` and a `file` but no line yet, reading each
 * file's text once through `fs`. Mutates and returns `issues`.
 */
export function withLines(issues: Issue[], fs: Pick<Fs, "readText">): Issue[] {
  const texts = new Map<string, string | undefined>();
  for (const i of issues) {
    if (i.offset === undefined || i.line !== undefined || i.file === undefined) continue;
    if (!texts.has(i.file)) texts.set(i.file, fs.readText(i.file));
    const text = texts.get(i.file);
    if (text !== undefined) i.line = offsetToLine(text, i.offset);
  }
  return issues;
}
