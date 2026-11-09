// The API's data transfer objects (the UI imports them as types from @smartmet-layer-editor/server/dto).
// Every file reference is checkout-relative POSIX (RelPath); absolute paths never leave the server,
// except the checkout's own path in StatusDto.checkout and TreeDto.checkout (shown in the UI).
import type { IssueCode, JsonPath, JsonValue, RootKind, SearchHit, Severity } from "@smartmet-layer-editor/core";

export type RelPath = string;
export interface IssueDto { severity: Severity; code: IssueCode; message: string; file?: RelPath; path?: JsonPath; line?: number }
export interface SourceRef { file: RelPath; line?: number; via?: "include" | "ref" | "substitution" }
export interface ProductEntry { file: RelPath; name: string; layerName?: string; errors?: number; warnings?: number } // counts absent until indexed
export interface TreeDto { checkout: string; roots: { root: RootKind; resources: RelPath[];
  customers: { name: string; products: ProductEntry[]; layerFiles: RelPath[] }[] }[] }
export interface DisplayText { text: string; sourceLines: number[] }
export interface ResolvedText { text: string; spans: { from: number; to: number; source: SourceRef }[] }
export interface OutlineDto { kind: "view" | "layer"; path: JsonPath; layerType?: string; tag?: string; qid?: string;
  parameter?: string; source: SourceRef; span?: [number, number]; children: OutlineDto[] }
export interface LayerDto { index: number; name?: string; title?: JsonValue; resolved?: ResolvedText; outline: OutlineDto[] }
export interface ProductDto { product: ProductEntry & { root: RootKind; customer: string }; raw: DisplayText;
  hasVariants: boolean; layers: LayerDto[]; issues: IssueDto[] }
export interface FileDto { file: RelPath; kind: "json" | "css" | "svg" | "other"; text?: string; compact?: DisplayText;
  tooLarge?: boolean; issues: IssueDto[]; usedBy?: ProductEntry[]; duplicates?: RelPath[] } // usedBy/duplicates absent until indexed
export interface SearchDto { hits: (Omit<SearchHit, "file"> & { file?: RelPath })[]; indexing: boolean }
// indexing: a build runs; updating: …and the previous build's results are served; failed: the last build failed.
// failure: indexing the product threw (its one "index-failed" error).
export interface ProblemsDto { products: (ProductEntry & { root: RootKind; customer: string; infos: number;
  codes: Partial<Record<IssueCode, number>>; failure?: string })[]; indexing: boolean; updating?: true; failed?: true }
// "failed": the last build failed (logged by the server); a previous index, if any, keeps serving.
export type IndexState = "building" | "ready" | "failed";
export interface StatusDto { checkout: string; roots: RootKind[]; index: { state: IndexState; done: number; total: number; builtAt?: string } }
export type EventDto = { type: "changed"; files: RelPath[] } | { type: "index"; state: IndexState; done: number; total: number; builtAt?: string };
