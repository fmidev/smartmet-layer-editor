// The API's data transfer objects (the UI imports them as types from @smartmet-layer-editor/server/dto).
// Every file reference is checkout-relative POSIX (RelPath); absolute paths never leave the server,
// except the checkout's own path in StatusDto.checkout and TreeDto.checkout (shown in the UI).
import type { CssEdit, IssueCode, JsonEdit, JsonPath, JsonValue, RootKind, SearchHit, Severity } from "@smartmet-layer-editor/core";

export type RelPath = string;
export interface IssueDto { severity: Severity; code: IssueCode; message: string; file?: RelPath; path?: JsonPath; line?: number }
export interface SourceRef { file: RelPath; line?: number; via?: "include" | "ref" | "substitution" }
export interface ProductEntry { file: RelPath; name: string; layerName?: string; errors?: number; warnings?: number } // counts absent until indexed
export interface TreeDto { checkout: string; roots: { root: RootKind; resources: RelPath[];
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
export interface StatusDto { checkout: string; roots: RootKind[]; index: { state: IndexState; done: number; total: number; builtAt?: string } }
export type EventDto = { type: "changed"; files: RelPath[] } | { type: "index"; state: IndexState; done: number; total: number; builtAt?: string };

// Editing (POST, JSON bodies). Every request names files checkout-relative; baseHash is the SHA-256
// hex of the raw bytes the edits were made against (FileDto.hash / ProductDto.hash).
/** Exactly one of json/css, matching the file's extension. */
export interface EditRequest { file: RelPath; baseHash: string; json?: JsonEdit[]; css?: CssEdit[] }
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
