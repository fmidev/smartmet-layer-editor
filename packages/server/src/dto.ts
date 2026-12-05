// The API's data transfer objects (the UI imports them as types from @smartmet-layer-editor/server/dto).
// Every file reference is checkout-relative POSIX (RelPath); absolute paths never leave the server,
// except the checkout's own path in StatusDto.checkout and TreeDto.checkout (shown in the UI).
import type { CapsCheck, CapsLayerInfo, CssEdit, IssueCode, JsonEdit, JsonPath, JsonValue, RootKind, SearchHit, Severity } from "@smartmet-layer-editor/core";

export type RelPath = string;
export interface IssueDto { severity: Severity; code: IssueCode; message: string; file?: RelPath; path?: JsonPath; line?: number }
export interface SourceRef { file: RelPath; line?: number; via?: "include" | "ref" | "substitution" }
export interface ProductEntry { file: RelPath; name: string; layerName?: string; errors?: number; warnings?: number } // counts absent until indexed
export interface TreeDto { checkout: string; /** definition files of gridded producers (gridding/*.json) */ gridding?: RelPath[]; roots: { root: RootKind; resources: RelPath[];
  customers: { name: string; products: ProductEntry[]; layerFiles: RelPath[] }[] }[] }
export interface DisplayText { text: string; sourceLines: number[] }
export interface ResolvedText { text: string; spans: { from: number; to: number; source: SourceRef }[] }
export interface OutlineDto { kind: "view" | "layer"; path: JsonPath; layerType?: string; tag?: string; qid?: string;
  parameter?: string; source: SourceRef; span?: [number, number]; children: OutlineDto[];
  /** True when the node (and every ancestor) is written at this very path in the product file itself: not from an
   * include, a ref: copy or a variant substitution. Only such nodes can be edited through their path. */
  inFile: boolean }
export interface LayerDto { index: number; name?: string; title?: JsonValue; resolved?: ResolvedText; outline: OutlineDto[] }
// text: the product file's exact text (absent when it is not valid UTF-8); hash: SHA-256 hex of its raw
// bytes, the baseHash of an edit (absent when it cannot be read).
export interface ProductDto { product: ProductEntry & { root: RootKind; customer: string }; raw: DisplayText;
  text?: string; hash?: string; /** every qid of the resolved layers (all variants) */ qids: string[];
  /** every `id` string member of the resolved layers (all variants); with qids, the SVG ids a copy must avoid */ ids: string[]; hasVariants: boolean; layers: LayerDto[]; issues: IssueDto[] }
// hash: SHA-256 hex of the file's raw bytes (also for a tooLarge file); usedBy/duplicates absent until indexed.
export interface FileDto { file: RelPath; kind: "json" | "css" | "svg" | "other"; text?: string; compact?: DisplayText;
  tooLarge?: boolean; hash?: string; issues: IssueDto[]; usedBy?: ProductEntry[]; duplicates?: RelPath[] }
export interface SearchDto { hits: (Omit<SearchHit, "file"> & { file?: RelPath })[]; indexing: boolean }
// indexing: a build runs; updating: …and the previous build's results are served; failed: the last build failed.
// failure: indexing the product threw (its one "index-failed" error).
export interface ProblemsDto { products: (ProductEntry & { root: RootKind; customer: string; infos: number;
  codes: Partial<Record<IssueCode, number>>; failure?: string })[]; indexing: boolean; updating?: true; failed?: true }
// "failed": the last build failed (logged by the server); a previous index, if any, keeps serving.
export type IndexState = "building" | "ready" | "failed";
export interface StatusDto { checkout: string; roots: RootKind[]; index: { state: IndexState; done: number; total: number; builtAt?: string };
  smartmet: SmartmetStatusDto }
export type EventDto = { type: "changed"; files: RelPath[] } | { type: "index"; state: IndexState; done: number; total: number; builtAt?: string }
  | { type: "smartmet"; status: SmartmetStatusDto } | { type: "git"; status: GitStatusDto }
  /**
   * the duplication report (GET /api/duplicates, /api/suggestions) or the probe index (refactoring
   * proofs) was computed again, or failed; both are computed lazily, when asked after a change
   */
  | { type: "analysis"; what: "report" | "probes"; state: "ready" | "failed"; generation: number }
  /** the undo/redo history was cleared (e.g. the branch changed); reason: a sentence for the user */
  | { type: "history"; reason: string }
  | RefactorCheckEvent;

/**
 * GET /api/smartmet: the SmartMet Server the preview uses. managed: a smartmetd started by the editor
 * with the checkout's roots (`roots`: wms, dali, those that exist); external: the user's own server,
 * health-checked every 10 s, and checked once reachable that it reads this checkout (`rootCheck`; `reason`
 * explains anything but "verified"); off: no preview (`reason` says why). `log`: the last 40 lines of
 * the managed child's output, absolute checkout paths written `<checkout>`; `reason` of an exit: the first
 * error line (a database one first), with a hint when it is about the database. POST /api/smartmet/restart
 * restarts a managed server (409 otherwise). The SSE `smartmet` event carries the status without `log` and
 * `errors`; fetch GET /api/smartmet for them.
 */
export interface SmartmetStatusDto {
  mode: "managed" | "external" | "off";
  state: "starting" | "ready" | "exited" | "unreachable" | "off";
  url?: string; roots?: RelPath[]; pid?: number; exitCode?: number | null; log?: string[]; reason?: string;
  /** managed: the first 20 distinct error-looking lines of the child's output (sanitised like `log`) */
  errors?: string[];
  /** managed: a warning to show while it runs (smartmetd listens on all interfaces) */
  note?: string;
  /** external: whether the server reads this checkout (a hidden test layer was published) */
  rootCheck?: "checking" | "verified" | "mismatch" | "unknown";
}

// Editing (POST, JSON bodies). Every request names files checkout-relative; baseHash is the SHA-256
// hex of the raw bytes the edits were made against (FileDto.hash / ProductDto.hash).
/** Exactly one of json/css, matching the file's extension. */
/** create: the file must be absent (baseHash ""); it is written as this text with the JSON or CSS edits applied. */
export interface EditRequest { file: RelPath; baseHash: string; json?: JsonEdit[]; css?: CssEdit[]; create?: string }
/** Creates `to` (which must not exist; its directory must) with `from`'s bytes and mode. */
export interface CopyRequest { from: RelPath; to: RelPath }
/**
 * POST /api/edit. Copies run first; an edit may then target a copy (its baseHash is the hash of the
 * copied bytes). Every file is checked before anything is written: one failed check writes nothing.
 * A file appears at most once among the edits, and at most once among the copy targets.
 */
export interface BatchEditRequest { edits: EditRequest[]; copies?: CopyRequest[]; label?: string }
/**
 * The files of the batch in request order (copies first) with their hashes now. For undo/redo, hash
 * "" means the file was removed (undo of a copy). undoId is "" when nothing changed.
 */
export interface EditResponse { files: { file: RelPath; hash: string }[]; undoId: string }
/** POST /api/edit/preview (a BatchEditRequest): what /api/edit would write, nothing written. `before` absent: a new file. */
export interface EditPreviewDto { files: { file: RelPath; before?: string; after: string }[] }
/** POST /api/undo and /api/redo; with `id`, refused (409 "history-changed") unless it is the next entry. */
export interface UndoRequest { id?: string }
/** 409: the file is not as expected. currentHash "" means it does not exist; currentText when readable. */
export interface ConflictDto { error: "conflict"; file: RelPath; currentHash: string; currentText?: string }
/** 422: the edit cannot be made minimally (applyJsonEdits/applyCssEdits refused) or the file is not UTF-8. */
export interface RefusedDto { error: "refused"; file: RelPath; reason: string }
/** 500: writing failed after `written` were already written (undoId names their history entry). */
export interface WriteFailedDto { error: "write-failed"; file: RelPath; written: RelPath[]; undoId?: string }
/** 409 from undo/redo: nothing to undo/redo, or `id` was not the next entry. */
export interface HistoryErrorDto { error: "nothing-to-undo" | "nothing-to-redo" | "history-changed" }
export interface HistoryEntryDto { id: string; label: string; files: RelPath[] }
/** GET /api/history: most recent first. In memory, per server process, at most 200 undo entries. */
export interface HistoryDto { undo: HistoryEntryDto[]; redo: HistoryEntryDto[] }

/** GET /api/includes: `name` is the text to put after `json:`, `picked` whether the server's lookup lands on `file`. */
export interface IncludeCandidate { name: string; file: RelPath; picked: boolean }
export interface IncludesDto { candidates: IncludeCandidate[]; /** the list was cut off: refetch with a longer prefix */ truncated?: true }

/**
 * GET /api/dependents?product=<rel>&path=<JSON JsonPath of the layer>&op=delete|move|insert[&to=<JSON path of a
 * layers array>&index=<n>]: what depends on the layer for that operation (core's Dependents, files relative, with
 * lines). move needs index (the drop position in `to`, counted before the removal); insert inserts into `to` at
 * index (default: right after the layer). `to` defaults to the layer's own array.
 * blocked: why the operation is refused (a ref: target would silently become another node).
 */
export interface DependentsDto {
  ids: { id: string; users: { file?: RelPath; path: JsonPath; attr: string; line?: number }[] }[];
  /** blocks: the op would make this ref silently copy a different node (the reason for `blocked`) */
  /** via: the ref depends on the layer through this other ref: string */
  refs: { ref: string; at: JsonPath; file: RelPath; line?: number; effect: "removed" | "shifted" | "inside"; blocks: boolean; via?: string }[];
  qidUsers: { qid: string; kind: "style" | "variant"; where: string; file?: RelPath; line?: number }[];
  /** ids the layer gets from an include, a ref: copy or a substitution: a duplicate would define them twice */
  copiedIds: { id: string; file?: RelPath; line?: number; via?: "include" | "ref" | "substitution" }[];
  blocked?: string;
}

// Colour scales (spec §4.5). A scale is addressed by a layer of a product (the resolved tree's path, as
// in OutlineDto, of the variant with index `variant`, default the first layer), or by an isoband /
// isoline layer file (its CSS is that of `product`, default the first product using the file).
export type ScaleTarget = { product: RelPath; layer: JsonPath; variant?: number } | { file: RelPath; product?: RelPath };
/** GET /api/smoothing?product=&layer=<JSON path>[&variant=]: the smoothing of an isoband, isoline or isolabel layer. */
export interface SmoothingSettingDto {
  setting: "smoother" | "sampling" | "subdivide" | "subdivide_min_cell_pixels" | "filter";
  /** the resolved value, absent when not set */
  value?: JsonValue;
  /** where the value is written */
  source?: SourceRef;
  /** where an edit writes: the value itself, else a new member of the layer object (exists false) */
  target?: { file: RelPath; path: JsonPath; exists: boolean; via?: "include" | "ref" | "substitution" };
  /** why it cannot be edited here */
  readOnly?: string;
}
export interface SmoothingDto {
  layerType: string;
  product: RelPath;
  /** the layer's parameter, the producer it reads (its own or inherited) and the map scale of its projection, when known */
  parameter?: string; producer?: string; metresPerPixel?: number;
  /** the `source` the layer inherits ("grid", "querydata"...), when given */
  source?: string;
  layerSource: SourceRef;
  settings: SmoothingSettingDto[];
  /** the schema checks of these settings and the smoothing rules */
  issues: IssueDto[];
  /** SHA-256 of the files the edits write: their baseHashes */
  hashes: Record<RelPath, string>;
  /** products using each of those files (absent until indexed) */
  usedBy?: Record<RelPath, ProductEntry[]>;
}
export type ColourSourceDto = "css" | "inline" | "layer" | "none";
/** A colour as written: `hex` (#rrggbb) and `alpha` for an rgba colour, `text` as written (or "none" …). */
export interface ColourDto { kind: "rgba" | "none" | "transparent" | "currentColor" | "opaque"; text: string; hex?: string; alpha?: number }
export interface ScaleBandDto {
  lo?: number; hi?: number; value?: number;
  /** an isoband written with `value` (lo = hi = value; edit `value`, not the limits) */
  point?: true;
  qid?: string; className?: string; autoQid?: boolean; autoClass?: boolean;
  fill?: ColourDto; stroke?: ColourDto;
  colourSource: ColourSourceDto; strokeSource: ColourSourceDto;
  /** effective stroke-width as written and where it comes from */
  strokeWidth?: string; strokeWidthSource: ColourSourceDto;
  /** the band's object: where it is written (file, line) and its path in that file */
  source: SourceRef; path: JsonPath;
  /** the band object has an `attributes` member written in it (false: none, or it comes from an include) */
  hasAttributes: boolean; attributesIncluded?: boolean;
}
export interface ScaleDto {
  kind: "isoband" | "isoline" | "isoline-generator";
  bands: ScaleBandDto[];
  /** the layer's parameter, and the CMYK palette its press product names (press.palette), when given */
  parameter?: string; pressPalette?: string;
  generator?: Record<string, JsonValue>; generatorSource?: SourceRef; generatorPath?: JsonPath;
  autoqid?: string; autoclass?: string;
  /** the layer's `css` as written and the file it resolves to */
  css?: string; cssFile?: RelPath;
  layerSource: SourceRef;
  /** detectPattern: the {}-pattern the names follow */
  pattern?: { qid?: string; className?: string };
  /** checkScale and the CSS file's own issues */
  issues: IssueDto[];
  /** SHA-256 of every file the scale is read from (bands, layer, CSS, the product): the op's baseHashes */
  hashes: Record<RelPath, string>;
  /** products using each of those files (absent until indexed) */
  usedBy?: Record<RelPath, ProductEntry[]>;
  /** the product the scale was read in (for a file target: the CSS context) */
  product?: RelPath;
  /** file target: the products using the file and the CSS file each gives it (at most 30) */
  contexts?: { product: RelPath; name: string; cssFile?: RelPath }[];
  /** the number of products using the file, when there are more than the contexts listed */
  contextsTruncated?: number;
  /** why operations are refused here (e.g. the scale is set by a variant) */
  readOnly?: string;
  /**
   * the bands are copied by `ref:` (the band list, the layer or a node above it): where the original is
   * written. Edits change that original, and so every copy of it. (A single band copied by ref: has
   * `via: "ref"` in its own source.)
   */
  copiedFrom?: SourceRef;
}
/** GET /api/scale/usage?product=&layer=: the scales the customer's products use for the layer's parameter, most used first. */
export interface ScaleUsageDto {
  parameter?: string;
  scales: { label: string; file?: RelPath; count: number; products: string[]; source: ScaleTarget; current?: true }[];
}
export type ScaleOp = "split" | "merge" | "insert" | "shift" | "regenerate" | "palette" | "copyPalette" | "colour" | "strokeWidth" | "generator" | "densify";
/**
 * POST /api/scale/op. The server re-reads the scale, runs the core operation and applies its edits as one
 * batch through the /api/edit path. Every file named in baseHashes (send ScaleDto.hashes) must be unchanged
 * and every file the op touches must be among them (409 otherwise). A refused op answers 422 (RefusedDto).
 * args: split {index, at}; merge {index}; insert {index, lo?, hi?, value?, colour?}; shift {delta, from?, to?}
 * (band indices, `to` exclusive); regenerate {pattern: {qid?, className?}}; palette {stops (2–5), from?, to?};
 * copyPalette {source: ScaleTarget}; colour {index, colour, which: "fill" | "stroke"}; strokeWidth {index, value}
 * (written in the class rule that sets it, else the band's attributes); generator {key, value}; densify {parts (2-4),
 * from?, to?}: every closed band split into equal parts, the pieces coloured towards the next band.
 */
export interface ScaleOpRequest { target: ScaleTarget; op: ScaleOp; args: Record<string, unknown>; baseHashes: Record<RelPath, string>; label?: string }

/** GET /api/styles?product=<rel>: styleModel of the resolved product. */
export interface StyleOverrideDto {
  qid?: string; tag?: string;
  /** path in the resolved product, where it is written, and its value */
  path: JsonPath; source?: SourceRef; value: JsonValue;
  issue?: IssueCode;
  /** the matched base (view) layer */
  base?: { path: JsonPath; layerType?: string; qid?: string; source?: SourceRef };
}
export interface StylesDto { styles: { name: string; title?: JsonValue; source?: SourceRef; overrides: StyleOverrideDto[] }[] }

// Preview (spec §6). The server builds every upstream request itself from validated parameters and
// forwards only GET /wms and /dali on the SmartMet Server's base URL (30 s timeout, no redirects).
/** 503 from every /api/preview route: no server to render on (see `status`). */
export interface NoServerDto { error: "no-server"; status: SmartmetStatusDto }
/**
 * 502 (map, options, cnf) or 404 (legend: "no-legend"): the server refused or failed. `status` is the
 * upstream HTTP status (0: no answer, e.g. a timeout); `text` the WMS ServiceException, X-WMS-Error or
 * X-Dali-Error text with the checkout path written `<checkout>`.
 */
export interface PreviewErrorDto { error: "server" | "no-legend"; status: number; text: string }
/**
 * GET /api/preview/map?product=<rel>&variant=<name>&style=<name>&time=<ISO 8601 UTC>&elevation=<n>&width=<px>&height=<px>&format=png|svg
 * answers the image bytes (WMS GetMap in EPSG:3857; Dali: customer, product, type and time only, the product
 * sets its own size). GET /api/preview/legend?product=…&variant=…&style=… answers a PNG legend.
 * GET /api/preview/options?product=<rel>&variant=<name> answers PreviewOptionsDto (from the server's
 * GetCapabilities, cached 30 s per server).
 */
export interface PreviewOptionsDto {
  times?: string[]; defaultTime?: string; elevations?: number[]; styles?: { name: string; title?: string }[];
  /** the layer is in the server's capabilities (always false for Dali products) */
  listed: boolean; note?: string;
  /** width and height apply (WMS); a Dali product sets its own size */
  sizeControls: boolean;
  /** the cnf stages that can be compared (a WMS product with variants: only 4) */
  stages: (1 | 2 | 3 | 4)[];
  /** the host of the server the preview compares with (--compare), when one is given: server=compare asks it */
  compare?: string;
  /**
   * WMS: the layer's own area in EPSG:3857 x1,y1,x2,y2, the box the map shows when none is given (the
   * capabilities' box, else the product's projection, else Europe); the Display mode's first view
   */
  area?: [number, number, number, number];
}
/**
 * GET /api/preview/basemaps(?server=compare): what the WMS preview's Display mode can draw under and over the
 * layer. `styles`: the server's OpenStreetMap basemaps (`basemap:osm:<style>` and, when present, the transparent
 * borders and place names `basemap:osm-labels:<style>`), found with a namespace=basemap GetCapabilities, in the
 * server's order; empty when it has none. `layers`: every layer of the server (by name), for free choice.
 * GET /api/preview/basemap?layer=&style=&bbox=&width=&height=&time=(&server=compare) answers a transparent PNG
 * GetMap of one of those layers (EPSG:3857); another layer is refused with 404, an unlisted style with 400, and
 * the server's own failure is a 502 PreviewErrorDto. A layer is checked against the last listing while an expired
 * one is asked again.
 */
export interface PreviewBasemapsDto {
  styles: { style: string; title: string; base: string; labels?: string }[];
  /** time: the layer has a time dimension (the map's time is sent; a time the layer does not list is left out upstream) */
  layers: { name: string; title?: string; styles?: string[]; time?: true }[];
}
/**
 * GET /api/preview/featureinfo?product&variant&style&time&elevation&bbox&width&height&i&j: the server's
 * GetFeatureInfo answer (application/json) at pixel (i, j) of the map of that box: typically time, longitude,
 * latitude, location, region and features (parameter: value).
 */
export interface PreviewFeatureInfoDto { info: JsonValue }
/**
 * GET /api/preview/capabilities?product=<rel>&variant=<name>: the layer as the server's GetCapabilities advertises
 * it, the product file's own metadata, and the checks of the two (worst first). Not listed: a note why.
 */
export interface PreviewCapabilitiesDto {
  listed: boolean; note?: string;
  layer?: CapsLayerInfo;
  product: { title?: string; abstract?: string; keywords?: string[]; hidden: boolean };
  checks: CapsCheck[];
}
/**
 * GET /api/preview/cnf?product=<rel>&variant=<name>&stage=1..4: the server's resolution of the product
 * (`type=cnf` / `format=cnf`) beside core's for the same stage (ResolutionStage: 1 parsed, 2 query-string
 * references, 3 includes, 4 ref: paths; the WMS GetMap stages are one lower from 2 on, and its stage 1
 * is core's 1 and 2). A WMS product with variants compares only at stage 4. `differences`: the first paths where they differ (at most 50).
 */
export interface PreviewCnfDto {
  server: JsonValue; core: JsonValue; equal: boolean; stage: 1 | 2 | 3 | 4;
  /** the stages that can be compared for this layer; another stage is refused with 400 */
  stages: (1 | 2 | 3 | 4)[];
  differences: { path: JsonPath; server?: JsonValue; core?: JsonValue }[];
  /** what the comparison leaves out, or why some difference is expected */
  notes?: string[];
}

// Git (spec §7.2). The server runs the system git in the checkout, one command at a time (in the
// writer's queue). Git's own messages are passed on with the checkout path written `<checkout>`.
export type GitChangeStatus = "modified" | "added" | "deleted" | "renamed" | "untracked";
/**
 * GET /api/git/status, and the SSE `git` event (sent when it changes, after writes and git operations).
 * defaultBranch: origin's HEAD, else "main". ahead/behind: against the upstream, or without one against
 * origin/<defaultBranch>. changed: files below the roots (wms, dali, csection); every other change is
 * counted in otherChanges. remote.webUrl: the https URL of origin's fetch URL (https, scp-like or ssh
 * forms). ticket: the TICKET of a `feature/<TICKET>` branch. requirePullRequest: the checkout's
 * .slayer.json git.requirePullRequest (default true): a direct push to the default branch is then an
 * emergency path only.
 */
export interface GitStatusDto {
  isRepo: boolean;
  branch?: string; detached?: boolean;
  defaultBranch?: string; onDefault: boolean;
  upstream?: string; ahead?: number; behind?: number;
  changed: { file: RelPath; status: GitChangeStatus; staged: boolean }[];
  otherChanges: number;
  remote?: { name: "origin"; webUrl?: string };
  ticket?: string;
  requirePullRequest?: boolean;
}
/**
 * GET /api/git/diff?file=<rel>: old = the file in HEAD (absent: not there), new = the working file
 * (absent: deleted). binary: either side is not UTF-8 text or holds NUL; tooLarge: over 2 MiB.
 */
export interface GitDiffDto { file: RelPath; old?: string; new?: string; binary?: true; tooLarge?: true }
/** 409 from a git route: git refused or failed (`message`: its output), or the request does not fit the branch. */
export interface GitErrorDto { error: "git" | "gh" | "not-a-repo" | "not-feature-branch" | "no-changes" | "changed-since-lint"; message: string;
  /** changed-since-lint: the files that changed after they were linted */ files?: RelPath[] }
/** POST /api/git/start: switch to feature/<ticket>, creating it from origin/<default> (after a fetch) when missing. Answers GitStatusDto. */
export interface GitStartRequest { ticket: string }
/**
 * POST /api/git/commit: lints `files`, then commits exactly them. 422 { error: "lint", lint } when the linters
 * block; 409 changed-since-lint when a file changed while it was linted. When the commit fails (e.g. a hook
 * refuses), files that had no staged changes before are unstaged again.
 */
export interface GitCommitRequest { files: RelPath[]; message: string; overrideLint?: boolean }
export interface GitCommitResponse { commit: string }
/** POST /api/git/push (body {}): pushes the feature branch to origin; never forced. */
export interface GitPushResponse { pushed: true; prUrl?: string }
/** POST /api/git/pr: `gh pr create`; 409 { error: "gh-unavailable", prUrl? } when gh is missing or not logged in. */
/**
 * POST /api/git/push-default: bypasses the pull request (an emergency path unless requirePullRequest is false). Pushes the feature branch
 * onto origin's default branch; confirm must be the default branch's name. Never forced (fast-forward only).
 */
export interface GitPushDefaultRequest { confirm: string }
export interface GitPushDefaultResponse { pushed: true; branch: string }
export interface GitPrRequest { title: string; body: string }
export interface GitPrResponse { prUrl: string }
/** 409 from POST /api/git/pr: gh is missing or not logged in to the remote's host; prUrl (GitHub-style hosts) opens in the browser. */
export interface GhUnavailableDto { error: "gh-unavailable"; prUrl?: string }
/** POST /api/git/discard: tracked → restored from HEAD; untracked or added → removed through the writer (undoable). Answers GitStatusDto. */
export interface GitDiscardRequest { file: RelPath; confirm: "discard" }

/**
 * The repository's linters on a list of files (Task 2). A tool with `reason` and not `ran` should have
 * run but could not: that blocks a commit, as an error does; warnings do not. Only files below the roots
 * (wms, dali, csection) are linted, not resources/ (the editor cannot edit or commit there); .json and
 * .jsonc go to eslint only, .css to stylelint, other files to xmllint and vnu.
 */
export type LintResultDto = {
  tools: { name: "eslint" | "stylelint" | "xmllint" | "vnu"; available: boolean; ran: boolean; reason?: string }[];
  problems: { file: RelPath; line?: number; column?: number; severity: "error" | "warning"; rule?: string; message: string; tool: string }[];
};

// Suggestions, the duplication report and refactoring (spec §8). The report and the probe index are
// computed in the background after each index build; while that runs the previous ones are served with
// `indexing: true` (and `updating: true` when there are previous ones).

/** The refactoring a suggestion or a report item offers: POST it as /api/refactor/preview's body. */
export type RefactorRequest =
  /** replace the block at `path` of `product` by `"json:<name>"` of `include` (a file with the same value) */
  | { kind: "use-include"; args: { product: RelPath; path: JsonPath; include: RelPath } }
  /** create `newFile` (a .json file, which must not exist) with the block and use it at every occurrence */
  | { kind: "extract-include"; args: { occurrences: { file: RelPath; path: JsonPath }[]; newFile: RelPath } }
  /** keep `keep`, delete the other identical files and repoint every reference (`files` includes `keep`) */
  | { kind: "consolidate"; args: { files: RelPath[]; keep: RelPath } }
  /** merge wms products of one customer into the first one's `variants`; the others are deleted */
  | { kind: "merge-variants"; args: { products: RelPath[] } };
export type RefactorKind = RefactorRequest["kind"];

export type SuggestionDto =
  | { kind: "use-include"; message: string; savingLines: number; target: { path: JsonPath; include: RelPath; name: string }; refactor: RefactorRequest }
  | { kind: "variant-of"; message: string; savingLines: number; target: { product: RelPath; group: RelPath[]; differing: JsonPath[] }; refactor: RefactorRequest };
/**
 * GET /api/suggestions?product=<rel>[&peek=1]: the §8.2 suggestions for one product, largest saving first.
 * peek=1 serves the latest report's suggestions without asking for a new analysis; unanalysed: no report
 * has been made yet (none is being made).
 */
/**
 * Never waits for the analysis: after a change the previous report's suggestions come with `stale: true`
 * (and `indexing` while a new one is made, asked for by this request); an `analysis` event (what "report")
 * says when to fetch again.
 */
/**
 * refactorDisabled (also in DuplicatesDto): why no refactoring can be applied in this checkout (e.g. it
 * contains symbolic links, which the equivalence proof does not model); the UI shows it and offers no actions.
 */
export interface SuggestionsDto { suggestions: SuggestionDto[]; indexing: boolean; updating?: true; stale?: true; failed?: true; unanalysed?: true; refactorDisabled?: string }

/**
 * GET /api/duplicates[?limit=<n>][&ranked=1]: the ranked duplication report (§8.1). Each list is sorted by
 * savingLines and holds the first `limit` entries (default 100, max 2000); `totals` counts the entries
 * before trimming. Lists inside an entry (files, occurrences, products, differing) are capped at 50 for
 * display, with `more` (`moreDiffering`) counting those left out; the refactoring requests stay complete
 * (`refactor` of a file or variant group lists every file/product; a block's `allOccurrences`, present only
 * when `more` is set, lists every occurrence, which extract-include needs). `ranked` (every item ordered,
 * variant groups that need new qids or cannot merge last, indexes into the returned lists) is only present
 * with ranked=1. A duplicate file group carries its consolidate refactoring, a variant group its
 * merge-variants one (only when `blockers` is empty). A repeated block offers extract-include of its
 * occurrences into a file the user names, or, with `existingInclude`, use-include at each occurrence.
 */
export interface DuplicatesDto {
  indexing: boolean; updating?: true; stale?: true; failed?: true; unanalysed?: true; refactorDisabled?: string;
  totals: { files: number; blocks: number; variants: number };
  limit: number;
  files: { files: RelPath[]; more?: number; bytes: number; keep: RelPath; reason: string; savingLines: number; savingBytes: number; refactor: RefactorRequest }[];
  blocks: { hash: string; text: string; lines: number; occurrences: { file: RelPath; path: JsonPath }[]; more?: number; allOccurrences?: { file: RelPath; path: JsonPath }[]; existingInclude?: RelPath; savingLines: number; savingBytes: number }[];
  variants: { products: RelPath[]; more?: number; differing: { path: JsonPath; values: Record<RelPath, JsonValue> }[]; moreDiffering?: number; addsQids: number; blockers: string[]; savingLines: number; savingBytes: number; refactor?: RefactorRequest }[];
  ranked?: { kind: "files" | "block" | "variants"; index: number; savingLines: number; savingBytes: number }[];
}

/**
 * 503 from /api/refactor/preview and /apply: the probe index of the current state of the checkout (needed by
 * the proof) is still being made after a change (waited up to 25 s); retry.
 */
export interface AnalysisUpdatingDto { error: "analysis-updating"; reason: string }
/**
 * 500 from /api/refactor/preview and /apply: making the probe index failed (the reason; details in the server
 * log). The next request tries again.
 */
export interface AnalysisFailedDto { error: "analysis-failed"; reason: string }
/** 422 from /api/refactor/preview: the refactoring cannot be planned (or would write outside the roots). */
export interface RefactorRefusedDto { error: "refused"; reason: string }
/** 409 from /api/refactor/apply: re-planning now gives a different plan (or none). */
export interface RefactorStaleDto { error: "stale"; reason: string }
/** 422 from /api/refactor/apply: the proof fails now; nothing was written. */
export interface ProofFailedDto { error: "proof-failed"; proof: ProofDto }
/** One difference the equivalence proof found (§8.4). variant: the WMS layer name. */
export interface ProofDifferenceDto { product: RelPath; variant?: string; what: "name" | "title" | "abstract" | "stage4"; detail: string }
/** checked: layers resolved before (WMS layers and variants, dali and csection products). */
export interface ProofDto { ok: boolean; checked: number; differences: ProofDifferenceDto[] }

/**
 * POST /api/refactor/preview (body RefactorRequest) → 200 RefactorPreviewDto, or 422 { error: "refused", reason }
 * when the refactoring cannot be planned (or would create a file in a missing or symlinked directory), or 503
 * AnalysisUpdatingDto. The plan is kept on the server for 10 minutes (at most 20 plans).
 * diff: every file the plan writes; old absent = created, new absent = deleted. baseHashes: the SHA-256 of each
 * file now ("" = must not exist).
 */
export interface RefactorPreviewDto {
  planId: string; kind: RefactorKind; title: string;
  diff: { file: RelPath; old?: string; new?: string }[];
  proof: ProofDto;
  baseHashes: Record<RelPath, string>;
}
/**
 * POST /api/refactor/apply { planId } → EditResponse + serverCheck. 404 { error: "unknown-plan" } (expired);
 * 409 ConflictDto (a file changed since the preview) or { error: "stale", reason } (the plan would now be
 * different); 422 { error: "proof-failed", proof } (never written). Written as one undoable batch labelled
 * with the plan's title. serverCheck pending: a `refactor-check` event follows.
 */
export interface RefactorApplyRequest { planId: string }
export type ServerCheckStatus = { status: "pending" } | { status: "skipped"; reason: string };
export interface RefactorApplyResponse extends EditResponse { serverCheck: ServerCheckStatus }
/**
 * The SSE event after an applied refactoring when a SmartMet Server was available (§8.4): the server's
 * GetCapabilities names, titles and abstracts and the stage-4 `cnf` of each affected layer before and
 * after. ok false: something differs (offer Undo) or the check could not complete (`error`).
 */
export interface RefactorCheckEvent {
  type: "refactor-check"; planId: string; ok: boolean;
  /** layers whose stage-4 cnf was compared (WMS layers and variants, dali products) */
  checked: number;
  /** affected layers (before and after); truncated: the cnf of some was not compared (at most 40 are) */
  total: number; truncated: boolean;
  /** changed: the capabilities changed and were compared after one more poll; settled: unchanged after the
   * 30 s cache and a rescan (45 s); timeout: 90 s passed */
  waited: "changed" | "settled" | "timeout";
  /** e.g. the checkout changed (another edit) during the check */
  note?: string;
  differences: { layer: string; what: "name" | "title" | "abstract" | "stage4"; detail: string }[];
  error?: string;
}

/** GET /api/press/locations?customer=: the locations of the customer's press products (Dali products with `press`). */
export interface PressLocationsDto {
  customer: string;
  /** the press products read, with their hashes (the base of the edits) */
  products: { file: RelPath; hash: string }[];
  groups: import("@smartmet-layer-editor/core").LocationGroup[];
}

/** GET /api/press/templates?customer=: the customer's press products with a `template` block (not copies of one). */
export interface PressTemplatesDto {
  customer: string;
  /** name: the product name below products/ without .json; hash: of the file, as read */
  templates: { file: RelPath; hash: string; name: string; title?: string; description?: string; fieldCount: number }[];
}

/** The press products of a Dali customer, for the product browser. */
export interface PressProductsDto {
  customer: string;
  /** name: below products/ without .json; folder: the directory part of name ("" at the top) */
  products: { file: RelPath; hash: string; name: string; folder: string; title?: string; page?: { width: number; height: number; unit: string }; template?: boolean }[];
}

/** A declared parameter of a superblock definition (press blocks design 2026-11-26). */
export interface SuperblockParameterDto {
  type: "int" | "number" | "string" | "bool" | "object";
  default?: import("@smartmet-layer-editor/core").JsonValue;
  label?: string;
  choices?: import("@smartmet-layer-editor/core").JsonValue[];
  min?: number;
  max?: number;
}

/**
 * GET /api/press/blocks?customer=: what the press blocks of a customer can name. The paths of the files are part of
 * the block contract (PRESS_BLOCK_DIRS); a file that cannot be read is listed with its problem.
 */
export interface PressBlocksDto {
  customer: string;
  /** area presets: the value of a block's `area` */
  areas: { name: string; file: RelPath; problem?: string; /** grid.cell_m and grid.producer of the preset (rule 9.8) */ cellM?: number; gridProducer?: string; /** the bounds are geographic (shape2ps smoothing refused) */ geographic?: boolean;
    /** west, south, east, north in degrees, and height / width in the map projection (press catalogue: towns of a regional map, block size) */
    bounds?: [number, number, number, number]; aspect?: number;
    /** the preset's projection object (a layer in the area's frame: the press centres of a pressure map) */
    projection?: Record<string, import("@smartmet-layer-editor/core").JsonValue> }[];
  /** symbol sets with a weather-code mapping: the value of a weathermap's `symbols` */
  symbolSets: { set: string; file: RelPath; parameter?: string; /** value to symbol name (relative to the set), for a table symbol cell */ values?: Record<string, string>; /** the default scale of the set */ scale?: number; problem?: string }[];
  /** isoband colour scales of the customer and the shared resources: the value of a weathermap contour's `isobands` */
  isobands: { name: string; value: string; file: RelPath; /** the stylesheet beside the scale, the value of the contour's `css` */ css?: string }[];
  /** mask shapes (Dali Maps) of the customer and the shared resources: the value of `inside` / `outside` */
  shapes: { name: string; value: string; file: RelPath }[];
  /** the customer stylesheet of table stripes and grid lines: the value of a table's `css`, whether it exists and whether it can be created */
  tableStylesheet: { value: string; file: RelPath; exists: boolean; canCreate: boolean };
  /** superblock definitions: the value of an instance's `definition`, with what its form needs */
  superblocks: { name: string; file: RelPath; hash: string; title?: string; description?: string; width?: number; height?: number;
    parameters: Record<string, SuperblockParameterDto>; problem?: string }[];
}

/** GET /api/press/symbols?customer=: the symbol sets of the customer and the products using each symbol. */
export interface PressSymbolsDto {
  customer: string;
  /** every Dali product of the customer with its hash (the base of edits) */
  products: { file: RelPath; hash: string }[];
  /** a set is a directory under symbols/ (e.g. "dalipress/laitos"); names are its symbol files */
  sets: { set: string; names: string[] }[];
  /** "<set>/<name>" → the products referring to it */
  uses: Record<string, RelPath[]>;
  /** "<set>/<name>" of the symbols an image layer can show (a viewBox on the root element), sorted */
  framed: string[];
}

/**
 * GET /api/fonts?families=["Roboto",...]: the font files fontconfig picks on the editor's machine for each family in
 * the four weight/style combinations (the SmartMet Server's text measuring uses fontconfig too). `substitute`: the
 * family fontconfig fell back to. GET /api/fonts/file?id= serves a face's file.
 */
export interface FontFacesDto {
  faces: { family: string; weight: "normal" | "bold"; style: "normal" | "italic"; id: string; file: string; substitute?: string }[];
  unresolved: string[];
}

/** GET /api/press/variables: what each settings variable separates in the customer's symbol mappings. */
export interface PressVariablesDto {
  customer: string;
  variables: Record<string, { parameter: string; below: string[]; above: string[]; mappings: number }[]>;
}

/** GET /api/effects?product=<rel>: the SVG filters the product's layers can name (url(#name)), and the customer's
 * shared library (<root>/resources/filters), where a new effect's file is written. own: in the customer's filters/. */
export interface FilterLibraryDto { dir: RelPath; filters: { name: string; file: RelPath; own: boolean; params: { name: string; default: string }[] }[] }
