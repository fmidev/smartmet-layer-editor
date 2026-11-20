export type JsonValue = null | boolean | number | string | JsonValue[] | { [k: string]: JsonValue };
export type JsonPath = (string | number)[];
export type Severity = "error" | "warning" | "info";

/** Every issue code core reports, grouped by where it comes from. */
export type IssueCode =
  // reading and parsing files
  | "file-missing"
  | "file-not-utf8"
  | "json-syntax"
  | "trailing-comma"
  | "css-syntax"
  // resolution (includes, references, substitutions)
  | "include-missing"
  | "include-cycle"
  | "ref-missing"
  | "qid-invalid"
  | "subst-matches-qid"
  | "subst-not-object"
  | "subst-upward-path"
  // WMS layer variants
  | "variants-not-array"
  | "variant-not-object"
  | "variant-no-name"
  | "variant-no-title"
  | "variant-key-unmatched"
  | "variant-failed"
  // product validation
  | "css-missing"
  | "svg-missing"
  | "id-missing"
  | "path-rejected"
  | "style-qid-unmatched"
  | "style-aborted"
  // the checkout index
  | "index-failed"
  // colour scales
  | "scale-inverted"
  | "scale-gap"
  | "scale-overlap"
  | "scale-duplicate-qid"
  | "scale-class-missing"
  | "scale-css-unused"
  | "css-duplicate-class"
  // the plugin reference (layer schema)
  | "schema-unknown-setting"
  | "schema-type"
  | "schema-value"
  // smoothing settings that do not do what they seem to (smoothing/smoothing.ts)
  | "smoothing-no-effect"
  | "smoothing-grid"
  // settings the WMS plugin ignores with grid engine data (validate/grid-support.ts)
  | "grid-unsupported"
  // settings the WMS plugin uses with grid engine data only (validate/grid-support.ts)
  | "querydata-unsupported"
  // gridded producers of the gridding directory (gridding/gridding.ts)
  | "gridding-invalid"
  | "gridding-advice"
  | "gridded-variant-unknown"
  | "gridded-parameter-unknown"
  | "gridded-layer-type"
  | "gridded-range";

/**
 * A problem found in the configuration. `file` and `path` locate it in a file's JSON tree;
 * `line` (1-based) and `offset` locate it in the file's text where that is known. Offsets are
 * string indices of the file's text (UTF-16 code units), not byte offsets.
 */
export interface Issue {
  severity: Severity;
  code: IssueCode;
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
