export type JsonValue = null | boolean | number | string | JsonValue[] | { [k: string]: JsonValue };
export type JsonPath = (string | number)[];
export type Severity = "error" | "warning" | "info";

/**
 * A problem found in the configuration. `file` and `path` locate it in a file's JSON tree;
 * `line` (1-based) and `offset` locate it in the file's text where that is known. Offsets are
 * string indices of the file's text (UTF-16 code units), not byte offsets.
 */
export interface Issue {
  severity: Severity;
  code: string;
  message: string;
  file?: string;
  path?: JsonPath;
  line?: number;
  offset?: number;
}

/**
 * Where a resolved value came from. `offset` / `length` span the value in the file's text
 * (string indices) for nodes built from parsed text; nodes created by a substitution have none.
 */
export interface Origin {
  file: string;
  path: JsonPath;
  via?: "include" | "ref" | "substitution";
  offset?: number;
  length?: number;
}
