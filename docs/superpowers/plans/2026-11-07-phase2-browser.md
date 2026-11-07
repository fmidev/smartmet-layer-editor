# Tessera Phase 2 — Read-only Browser Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rename the project to Tessera and ship the read-only browser. You start it with `tessera --conf ~/wms-conf` and open the URL it prints. It shows the checkout tree, search, each product as written and as the server resolves it with every value linked to its source file and line, the instant checks, and who uses each file.

**Architecture:**
- `@tessera/core` (phase 1) gains display and index functions.
- New `@tessera/server` (Fastify, 127.0.0.1 only) reads the checkout through a confined file system. It serves JSON DTOs and a server-sent event stream, and rebuilds the checkout index in the background without blocking requests.
- New `@tessera/ui` (React + Vite + CodeMirror 6, read-only) renders those DTOs. The server serves the built UI.
- No endpoint writes anything in phase 2.

**Tech Stack:** Node 22, TypeScript 5.8.3, npm workspaces, Vitest 4.1.12, Fastify 5, React 19, Vite 8, CodeMirror 6.

**Spec:** `docs/superpowers/specs/2026-11-07-wms-editor-design.md` (phase 2 = §10 item 2; layout §4.1, product view §4.2, compact format §4.4, variants note §4.7, used-by §4.8, instant checks §7.1.1, server security §7.4, server tests §9). Phase 1 decisions and parked items: `docs/superpowers/phase1-notes.md`.

## Global Constraints

- Work on branch `phase2-browser` from `master`. Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- After Task 1, the project name is **Tessera**:
  - packages `@tessera/core`, `@tessera/server`, `@tessera/ui`;
  - root package `tessera`;
  - command `tessera`.
- Dependencies are pinned to exact versions (no `^`/`~`), each published at least 2 weeks before 2026-11-07:
  - fastify 5.12.7, @fastify/static 10.1.7;
  - react 19.3.1, react-dom 19.3.1, @types/react 19.3.0, @types/react-dom 19.3.0;
  - vite 8.3.5, @vitejs/plugin-react 6.1.2;
  - @codemirror/view 6.43.15, @codemirror/state 6.7.6, @codemirror/lang-json 6.0.2;
  - @testing-library/react 16.3.3, jsdom 30.1.3.
  - Keep the existing pins: typescript 5.8.3, vitest 4.1.12, @types/node 22.15.21.
  - If a pin conflicts with a peer range (for example vite vs vitest), take the newest version that is at least 2 weeks old and satisfies both, and record it in the ledger.
  - `npm audit` must report no high or critical advisories.
- If npm 10 crashes resolving the lockfile, regenerate it with `npx -y npm@11 install` and confirm `npm ci` works with the system npm (phase 1 precedent, R4b).
- `@tessera/core`'s main entry stays browser-safe: no `node:*` import reachable from `src/index.ts`. The existing `test/entry.test.ts` must keep passing.
- **Read-only:** nothing in `packages/server/src` writes, renames or deletes files. No API route accepts a method other than GET or HEAD.
- Never modify `~/wms-conf`. Unit tests use fixtures. Whole-checkout tests are opt-in via `WMS_CONF` (phase 1 rule R3).
- Every path in the API (query parameters, DTO fields) is checkout-relative POSIX (`RelPath`, e.g. `wms/customers/fmi/products/a/b.json`). Absolute paths never leave the server.
- Security (§7.4):
  - the server listens on 127.0.0.1 only;
  - a random per-session token is required on every `/api` call;
  - no CORS headers are ever sent;
  - every file access goes through the confined Fs (Task 6).
- Every displayed value links to the file and line it comes from (§4.1).

## Review Focus

1. **Broken product file:** syntax error, not UTF-8, or deleted while open. Expected: `/api/product` answers 200 with the raw text and the issue (404 if the file is gone), the UI shows the issue, never a 500 or a blank page. Tests: Task 7 Step 1 (`broken product`), Task 10 Step 1 (`shows issues of an unparseable product`).
2. **The checkout changes while the server runs**, e.g. the user edits in their own editor or runs `git checkout` on another branch, touching hundreds of files. Expected: open views refetch, the index rebuilds once per burst, and deleted files give clean 404s. Test: Task 7 Step 1 (`coalesces a burst of changes`).
3. **File names with spaces, `#`, `%`, `?`, `+` or non-ASCII characters** (ä, ×). Expected: tree links, routes and API parameters round-trip. Tests: Task 6 Step 1 (`toAbs accepts unusual names`), Task 9 Step 1 (`route round-trips unusual names`).
4. **Includes or symlinks pointing outside the checkout** (`json:../../../etc/x`, a symlink to `/tmp`). Expected: treated as missing and never read, shown as a broken include. Tests: Task 6 Step 1 (`confinedFs hides outside targets`, `include outside checkout is include-missing`).
5. **The index is still building** at startup or after a change when the user opens the tree, search or problems. Expected: endpoints answer at once with partial data and `index.state: "building"`, the UI says "Indexing n / N", and nothing blocks. Tests: Task 5 Step 1 (`yields while building`), Task 7 Step 1 (`answers while indexing`).

---

### Task 1: Rename the project to Tessera

**Files:**
- Modify: `package.json`, `packages/core/package.json`, `package-lock.json`, `packages/core/src/index.ts`, `packages/core/src/node.ts`, any file under `packages/core` that contains `wms-editor` (except comments that describe the phase 1 history).
- Modify: `docs/superpowers/specs/2026-11-07-wms-editor-design.md` (title, Decisions table, Packaging line).

**Interfaces:**
- Produces: package name `@tessera/core` (entries `.` and `./node` unchanged), root package `tessera`.

- [ ] **Step 1: Rename.**
  - Root `package.json`: `"name": "tessera"`.
  - `packages/core/package.json`: `"name": "@tessera/core"`.
  - Replace `@wms-editor/core` everywhere in source and comments.
  - Regenerate the lockfile.
- [ ] **Step 2: Update the spec.**
  - Title: `# Tessera — WMS/WMTS/OGC Tiles Configuration Editor — Design`.
  - Add a Decisions row: `| Name | Tessera (renamed from wms-editor on 2026-11-07): the editor covers WMS, WMTS and OGC Tiles configuration. |`.
  - Packaging line: `tessera --conf ~/wms-conf [--smartmet http://localhost:8080]` (after `npm link` in the repo; `npm start -- --conf …` also works).
  - Leave the file name and the phase 1 plan unchanged (history).
- [ ] **Step 3: Verify.**
  - `grep -rn "wms-editor" --exclude-dir=node_modules --exclude-dir=.git --exclude-dir=sketch-2026-04 --exclude-dir=docs .` prints nothing.
  - `npm test -w @tessera/core` gives 344 passed.
  - `npm run typecheck -w @tessera/core` is clean.
  - `npm ci` succeeds.
- [ ] **Step 4: Commit.** `chore: rename project to Tessera (@tessera/core)`

### Task 2: Core: parked phase 1 items

**Files:**
- Modify: `packages/core/src/index.ts`, `src/tree/tree.ts`, `src/types.ts`, `src/resolve/lookup.ts`, `src/validate/validate.ts`, `src/usage/usage.ts`, `src/jsondoc/parse.ts`.
- Test: `test/tree.test.ts`, `test/lookup.test.ts`, `test/validate.test.ts`, `test/usage.test.ts`, `test/jsondoc-parse.test.ts`, `test/entry.test.ts`.

**Interfaces:**
- Produces (all exported from `src/index.ts`):
  - `offsetToLine(text: string, offset: number): number`, `readTextFile(fs: Fs, file: string, issues: Issue[]): string | undefined`, `decodeUtf8(bytes: Uint8Array): string | undefined` (export only);
  - `looksValidFilename(name: string): boolean` (now exported);
  - `listLayerFiles(co: Checkout, root: RootKind, customer: string): string[]`: absolute paths of every regular file under `customers/<customer>/layers/`, recursive, byte order, symlinked directories not followed;
  - `listResourceFiles(co: Checkout, root: RootKind): string[]`: same, for `<root>/resources/`;
  - `openCheckout` throws `Error("Checkout path must be absolute: <path>")` for a path not starting with `/`;
  - new IssueCode `"path-rejected"` (error).

- [ ] **Step 1: Write the failing tests.**
  - `tree.test.ts`:
    - `listLayerFiles lists nested files in byte order` (fixture `wms/customers/fmi/layers/isobands/b.json`, `…/layers/a.css`, `…/layers/isobands/A.json` → `[".../layers/a.css", ".../layers/isobands/A.json", ".../layers/isobands/b.json"]`);
    - `listResourceFiles lists resources`;
    - `openCheckout rejects relative paths` (`expect(() => openCheckout(fs, "conf")).toThrow("Checkout path must be absolute")`).
  - `lookup.test.ts` / `validate.test.ts`: `css name with .. reports path-rejected`. A product whose layer has `"css": "../secret.css"` gets exactly one issue with code `path-rejected`, message containing `'../secret.css'` and `"./" or ".."`, and no `css-missing`. Same for an SVG `symbol` name containing `./`.
  - `usage.test.ts`: `hash uses the file bytes`. With `memFs` given a `Uint8Array` that is valid UTF-8 and contains a BOM, `hash(file)` equals `sha256Hex(bytes)`; for a non-UTF-8 byte file, `hash` is defined (bytes readable) and `usedBy` still works.
  - `jsondoc-parse.test.ts`: `a leading BOM is accepted`. `parseJsonDoc("﻿{\"a\":1}")` gives value `{a:1}` and no `json-syntax` issue (jsoncpp skips a BOM); offsets still index the original text.
  - `entry.test.ts`: the new names are exported from the main entry.
- [ ] **Step 2: Run the tests; they fail.** `npm test -w @tessera/core`.
- [ ] **Step 3: Implement.**
  - `resolveFilePath` / `resolveSvgPath` return `{ file?: string; tested: string[]; rejected?: true }` when `check_attack` fires.
  - `validateProduct` turns `rejected` into `path-rejected`: "File name '<name>' is rejected by the server (it contains \"./\" or \"..\")".
  - `buildUsageIndex.hash` uses `Fs.readBytes` when present, else falls back to the UTF-8 encoding of `readText`.
  - `parseJsonDoc` skips one leading U+FEFF for parsing but reports offsets in the original text.
- [ ] **Step 4: Run the tests and typecheck; all pass.**
- [ ] **Step 5: Commit.** `core: layer/resource listing, path-rejected, byte hashes, BOM, exports`

### Task 3: Core: compact display with source mapping, resolved display with spans

**Files:**
- Modify: `packages/core/src/format/compact.ts`, `src/index.ts`
- Create: `packages/core/src/format/resolved.ts`
- Test: `test/compact.test.ts`, `test/resolved.test.ts`

**Interfaces:**
- Consumes: `RNode`, `toJson`, `Origin`, `CompactOptions`.
- Produces:
  - `formatCompactMapped(text: string, opts?: CompactOptions): { text: string; sourceLines: number[] }`. `sourceLines[i]` is the 1-based line, in the source text, of the first token or comment on display line `i + 1`. When the text does not parse, it returns the text unchanged and `sourceLines = [1..lineCount]`. `formatCompact(text, opts)` returns `formatCompactMapped(text, opts).text`, so existing tests are unchanged.
  - `formatResolved(node: RNode, opts?: CompactOptions): { text: string; spans: ResolvedSpan[] }`.
  - `interface ResolvedSpan { from: number; to: number; path: JsonPath; origin: Origin }`. There is one span per node, containers included. `from`/`to` are offsets in `text` and `path` is the node's path in the resolved tree. Spans are sorted by `from`, then by decreasing `to` (parents first).

- [ ] **Step 1: Write the failing tests.**
  - `compact.test.ts`:
    - `sourceLines maps display lines to source lines`: input `'{\n  "a": 1,\n  // note\n  "b": [\n    1,\n    2\n  ]\n}\n'` gives text `'{\n  "a": 1,\n  // note\n  "b": [1, 2]\n}'` (same layout rules as phase 1) and `sourceLines` `[1, 2, 3, 4, 8]`;
    - `unparseable text maps to itself`;
    - `CRLF source lines are counted once`.
  - `resolved.test.ts`:
    - `layout follows the compact rules`: a node built with `fromJson({a:1,b:[1,2],c:{d:"x".repeat(120)}}, origin)` gives `JSON.parse(text)` deep-equal to `toJson(node)`, `"b": [1, 2]` on one line, and `c` one member per line;
    - `every node has a span with its origin`: for each span, `text.slice(from, to)` re-parses to `toJson` of the node at `path`, and `origin` is that node's origin; the root span is `[0, text.length]`;
    - `key order is entry order` (not sorted);
    - `strings are JSON-escaped` (a value with `"` and `\n`).
- [ ] **Step 2: Run; the tests fail.**
- [ ] **Step 3: Implement.** Extend the existing compact printer to record the source line of each emitted line. `formatResolved` prints the RNode directly (no comments exist in a resolved tree), using the same "one line if it holds no multi-line child and fits `width`, else one member per line" rule, and records spans while printing. Numbers print as `JSON.stringify` prints them; the resolved view shows values, not source spelling. Export both functions and `ResolvedSpan`.
- [ ] **Step 4: Run; pass. Run `npm run test:checkout` with `WMS_CONF` and confirm the lossless suites still pass.**
- [ ] **Step 5: Commit.** `core: compact display line map; resolved display with source spans`

### Task 4: Core: product outline

**Files:**
- Create: `packages/core/src/outline/outline.ts`
- Modify: `src/index.ts`
- Test: `test/outline.test.ts`

**Interfaces:**
- Consumes: `RNode`, `Origin`, `JsonPath`.
- Produces:
  - `productOutline(root: RNode): OutlineNode[]`;
  - `interface OutlineNode { kind: "view" | "layer"; path: JsonPath; layerType?: string; tag?: string; qid?: string; parameter?: string; origin: Origin; children: OutlineNode[] }`.

  Views are the elements of the root's `views` array. Layers are the elements of a node's `layers` array, recursively; a root without `views` but with `layers` yields those layers at top level. `layerType`, `tag`, `qid` and `parameter` are the string values of the members `layer_type`, `tag`, `qid` and `parameter` (omitted when absent or not a string). `path` is the path in the resolved tree.

- [ ] **Step 1: Write the failing tests** (in `outline.test.ts`, using `fixture` + `resolveProduct`):
  - `views and nested layers`: views → layers → layers gives the right nesting, kinds, paths (`["views",0,"layers",1,"layers",0]`), layer_type/qid/parameter;
  - `included layer keeps include origin`: a layer brought in by `json:` has `origin.via === "include"` and `origin.file` = the included file;
  - `ref layer has via ref`;
  - `root layers without views`;
  - `non-string qid is omitted`.
- [ ] **Step 2: Run; the tests fail.** **Step 3: Implement.** **Step 4: Run; pass.**
- [ ] **Step 5: Commit.** `core: product outline`

### Task 5: Core: checkout index with search and problem counts

**Files:**
- Create: `packages/core/src/index/checkout-index.ts`, `src/index/search.ts`
- Modify: `src/usage/usage.ts` (factor the per-product step into a builder that both `buildUsageIndex` and the new index use), `src/index.ts`
- Test: `test/checkout-index.test.ts`, `test/search.test.ts`; extend `test/checkout/resolve.test.ts` (opt-in).

**Interfaces:**
- Consumes: `listProducts`, `listLayerFiles`, `listResourceFiles`, `expandWmsLayers`, `resolveProduct`, `validateProduct`, `UsageIndex`.
- Produces:

```ts
export type SearchField = "customer" | "path" | "layerName" | "file" | "qid" | "parameter" | "producer";
export interface SearchHit { kind: "customer" | "product" | "file"; root: RootKind; customer: string; file?: string; label: string; field: SearchField; value: string }
export interface ProductProblems { product: ProductRef; errors: number; warnings: number; infos: number; codes: Partial<Record<IssueCode, number>> }
export interface CheckoutIndex {
  usage: UsageIndex;
  search(query: string, limit?: number): SearchHit[];   // limit default 50
  problems(): ProductProblems[];                          // products with ≥1 error or warning, listProducts order per root
  problemsOf(file: string): ProductProblems | undefined;  // by product file (absolute)
}
export function buildCheckoutIndex(co: Checkout, opts?: {
  pause?: () => Promise<void>;          // awaited every `batch` products; the server passes a setImmediate promise
  batch?: number;                       // default 10
  onProgress?: (done: number, total: number) => void;
}): Promise<CheckoutIndex>;
```

  Search data per product:
  - customer;
  - `path` = `name`;
  - `layerName` = the wms layer name and every variant name;
  - every string value of members named `qid`, `parameter` and `producer` anywhere in the resolved trees (all variants).

  Per layer or resource file: `field: "file"` with the path relative to the checkout.

  Customers are hits of kind `customer`. `label` is `<root>/<customer>/<name>` for products, the checkout-relative path for files, and `<root>/<customer>` for customers.

  Matching: the query is split on whitespace. A hit matches when every term (case-insensitive) is a substring of `label + " " + value`.

  Ranking:
  1. value equals the query;
  2. value starts with the query;
  3. any other match.

  Within a rank, order by the field order above, then label in byte order. A product appears once per (field, value).

- [ ] **Step 1: Write the failing tests.**
  - `checkout-index.test.ts` (fixture with two wms products, one with 2 variants, one dali product with a scale gap):
    - `usage matches buildUsageIndex`: same `usedBy` and `duplicates` for every file;
    - `problems counts issues per product`: the dali product has `warnings ≥ 1` and `codes["scale-gap"] === 1`; a clean product is absent from `problems()`;
    - `yields while building`: with `batch: 1` and a `pause` that counts calls, `pause` is called once per product and `onProgress` reaches `(total, total)`.
  - `search.test.ts`:
    - `finds a product by parameter`: `search("Temperature")` contains `{field: "parameter", value: "Temperature"}` for the right file;
    - `all terms must match`: `search("fmi temp")` matches only fmi products;
    - `exact before prefix before substring`;
    - `variant names are layerName hits`;
    - `finds layer files by name`;
    - `empty query returns []`.
  - `test/checkout/resolve.test.ts` (opt-in): `buildCheckoutIndex over the checkout`: finishes, `search("temperature")` is non-empty, the `problems()` error total equals the sum of `validateProduct` errors, and the time is reported.
- [ ] **Step 2: Run; the tests fail.** **Step 3: Implement.** **Step 4: Run unit tests, typecheck and the opt-in checkout suite; all pass.**
- [ ] **Step 5: Commit.** `core: background-friendly checkout index with search and problem counts`

### Task 6: Server: package, confined file system, path mapping, request security

**Files:**
- Create:
  - `packages/server/package.json` (name `@tessera/server`; deps `@tessera/core` (workspace), fastify, @fastify/static; dev typescript, vitest, @types/node);
  - `packages/server/tsconfig.json`, `packages/server/vitest.config.ts`;
  - `src/confine.ts`, `src/paths.ts`, `src/security.ts`;
  - tests `test/confine.test.ts`, `test/paths.test.ts`, `test/security.test.ts`, `test/readonly.test.ts`.
- Modify: `packages/core/package.json`, `packages/core/tsconfig*.json`, root `package.json` (workspace scripts), `tsconfig.base.json` (if needed).

**Interfaces:**
- Build wiring (decided here, used by every later task):
  - `@tessera/core`'s exports become `{ ".": { "source": "./src/index.ts", "default": "./dist/index.js" }, "./node": { "source": "./src/node.ts", "default": "./dist/node.js" } }`.
  - New `tsconfig.build.json` emits `dist/` (JS + .d.ts); script `build`.
  - Vitest and Vite configs set `resolve.conditions: ["source"]`, and every tsconfig sets `"customConditions": ["source"]`, so dev, tests and typecheck use the TS source while Node at runtime uses `dist`.
  - The server builds the same way to `packages/server/dist`.
- Produces:
  - `confinedFs(rootReal: string, base?: Fs): Fs`, with `base` defaulting to `nodeFs`.
    - Before each operation the path is resolved with `fs.realpathSync.native`. If that fails, or the result is not `rootReal` or inside it (component-wise: `path.relative` is not `..`-prefixed and not absolute), the operation behaves as if the file is missing (`readText`/`readBytes` undefined, `isFile`/`isDir` false, `list` []).
    - `list` drops entries whose real path is outside.
  - `toAbs(co: Checkout, rel: string): string | undefined`. It returns undefined for an empty path, a leading `/`, any `.`, `..` or empty segment, `\`, NUL, or a first segment that is not in `co.roots`. Otherwise it returns `co.path + "/" + rel`.
  - `toRel(co: Checkout, abs: string): string` (throws if outside).
  - `securityHook(opts: { token: string; port: () => number }): onRequestHookHandler`, applied to every request:
    - The Host header must be `127.0.0.1:<port>` or `localhost:<port>`; otherwise 403.
    - An `Origin` header, if present, must be `http://127.0.0.1:<port>` or `http://localhost:<port>`; otherwise 403.
    - `Sec-Fetch-Site: cross-site` gives 403.
    - For `/api/*`: the method must be GET or HEAD (otherwise 405), and the token must be given as `Authorization: Bearer <token>` or, for `/api/events` only, as the query parameter `token`. A wrong or missing token gives 401. Tokens are compared with `crypto.timingSafeEqual` on equal-length buffers.
    - Every response gets `Content-Security-Policy: default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`.
    - No `Access-Control-*` header is ever set.
  - `newToken(): string`: 32 random bytes, base64url.

- [ ] **Step 1: Write the failing tests** (real temp directories under `os.tmpdir()`, removed in `afterAll`):
  - `confine.test.ts`:
    - `confinedFs reads inside files`;
    - `confinedFs hides outside targets`: a symlink `wms/customers/x/layers/out.json -> <tmp>/outside.json` reads as missing, and `list` omits it;
    - `sibling-prefix escape`: root `/tmp/a/conf` with a symlink into `/tmp/a/conf2` is outside;
    - `include outside checkout is include-missing`: `validateProduct(openCheckout(confinedFs(root), root), p)` for a product with `"json:../../../../outside.json"` reports `include-missing` and never calls `readText` on the outside path (spy on a wrapped base Fs).
  - `paths.test.ts`:
    - `toAbs rejects traversal`: `""`, `/wms/x`, `wms/../x`, `wms/./x`, `wms//x`, `wms\\x`, `wms/x\0`, `.git/config`, `node_modules/x` all give undefined;
    - `toAbs accepts unusual names`: `wms/customers/fmi/products/ä ×#%?+.json` maps and `toRel` round-trips.
  - `security.test.ts` (a Fastify app with the hook and a dummy `/api/ping`, listening on port 0, requests with `fetch`):
    - no token → 401; wrong token → 401; right token → 200;
    - `Host: evil.example:<port>` → 403;
    - `Origin: http://evil.example` → 403;
    - `POST /api/ping` → 405;
    - token as a query parameter accepted only on `/api/events`;
    - responses carry the CSP, nosniff and no-referrer headers and no `access-control-allow-origin`;
    - the server address is `127.0.0.1`.
  - `readonly.test.ts`: `server source never writes`. No file in `packages/server/src` matches `/\b(writeFile|appendFile|rename|unlink|rm|rmdir|mkdir|copyFile|truncate|createWriteStream|symlink|chmod|utimes)(Sync)?\b/`.
- [ ] **Step 2: Run; the tests fail.** `npm test -w @tessera/server`.
- [ ] **Step 3: Implement**, including the core build wiring; `npm run build -w @tessera/core` produces `dist/index.js` and `dist/node.js`.
- [ ] **Step 4: Run server and core tests, both typechecks, and `npm audit`; all pass.**
- [ ] **Step 5: Commit.** `server: package, confined Fs, path mapping, request security; core build`

### Task 7: Server: checkout state, watcher, API and DTOs

**Files:**
- Create: `packages/server/src/dto.ts`, `src/state.ts`, `src/api.ts`, `src/app.ts`
- Test: `packages/server/test/api.test.ts`, `test/state.test.ts`, `test/fixture.ts` (writes a small checkout into a temp directory)

**Interfaces:**
- Consumes: everything from Tasks 2–6.
- Produces, in `src/dto.ts` (the UI imports these as types from `@tessera/server/dto`; add that export to `package.json`):

```ts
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
export interface ProblemsDto { products: (ProductEntry & { root: RootKind; customer: string; infos: number;
  codes: Partial<Record<IssueCode, number>> })[]; indexing: boolean }
export interface StatusDto { checkout: string; roots: RootKind[]; index: { state: "building" | "ready"; done: number; total: number; builtAt?: string } }
export type EventDto = { type: "changed"; files: RelPath[] } | { type: "index"; state: "building" | "ready"; done: number; total: number };
```

- Routes (in `src/api.ts`); all `file` parameters go through `toAbs` (400 on undefined):
  - `GET /api/status` → `StatusDto`.
  - `GET /api/tree` → `TreeDto`, with counts from `index.problemsOf` when ready.
  - `GET /api/product?file=` → `ProductDto`.
    - 404 when the file is missing or is not a product (not under `<root>/customers/<c>/products/`, or fails `looksValidFilename`).
    - `raw` is `formatCompactMapped` of the file text. If the text is unreadable, `raw` is empty and the read issue goes in `issues`.
    - `layers`: for wms, one per `expandWmsLayers` layer; otherwise one from `resolveProduct`.
    - `resolved` comes from `formatResolved`. Spans and the outline map `Origin` to `SourceRef`, with the line computed from `origin.offset` in that file's text (cache texts per request).
    - `outline[].span` is the outline node's span in `resolved.text` (by `path`).
    - `issues` comes from `validateProduct`, with `file` relative.
  - `GET /api/file?file=` → `FileDto`.
    - `kind` by extension.
    - Files over 2 MiB give `tooLarge: true` and no text.
    - JSON gets `compact` and `parseJsonDoc` issues.
    - `usedBy`/`duplicates` come from the index when ready.
  - `GET /api/search?q=&limit=` → `SearchDto`, empty while indexing, with `indexing: true`.
  - `GET /api/problems` → `ProblemsDto`.
  - `GET /api/events` → `text/event-stream`, one `data: <EventDto JSON>` per event, a comment ping every 25 s.
- `src/state.ts`: `class CheckoutState`, constructed with `(co: Checkout, opts: { watch: boolean; debounceMs?: number /* 300 */ })`; methods `start(): void`, `close(): void`, `subscribe(fn: (e: EventDto) => void): () => void`, `index(): CheckoutIndex | undefined`, `status(): StatusDto["index"]`.
  - The index is built with `buildCheckoutIndex(co, { pause: () => new Promise(r => setImmediate(r)) })`.
  - The watcher is `fs.watch(<root dir>, { recursive: true })` per root. Changes collect for `debounceMs`, then one `changed` event (relative paths) is sent and one rebuild starts. A change during a rebuild marks the state dirty, so exactly one more rebuild follows.
  - The previous index keeps serving until the new one is ready.
- `src/app.ts`: `createApp(opts: { conf: string; token: string; port: () => number; uiDir?: string; watch?: boolean }): Promise<{ app: FastifyInstance; state: CheckoutState }>`.
  - `conf` is realpath'd, and `openCheckout(confinedFs(real), real)` is used.
  - `securityHook` is registered, and `@fastify/static` serves `uiDir` at `/` when it is given.

- [ ] **Step 1: Write the failing tests** (`api.test.ts` against `createApp` with a temp fixture checkout, listening on 127.0.0.1:0, the real token):
  - `tree lists products, layer files and resources`;
  - `product shows raw, resolved and outline with sources`:
    - for a product including `json:isobands/t.json`, the outline layer from the include has `source.file` = the include's RelPath, `source.via` = `"include"` and the right `source.line`;
    - every `resolved.spans[].source.file` is relative;
    - `raw.sourceLines.length` equals the number of lines in `raw.text`;
  - `variants product lists its layers`: `hasVariants` is true and `layers[].name` are the variant names;
  - `broken product`: a syntax error gives 200, `raw.text` = the file text and an issue `json-syntax` with a line; a non-UTF-8 file gives 200 and `file-not-utf8`; a missing file gives 404; `file=wms/../x` gives 400; a layer file passed as `product` gives 404;
  - `file shows compact JSON, issues, usedBy and duplicates` (after the index is ready);
  - `file over 2 MiB is tooLarge`;
  - `answers while indexing`: with a `buildCheckoutIndex` pause that blocks until released, `/api/tree`, `/api/search` (indexing true) and `/api/problems` answer within 500 ms, and `/api/status` shows `state: "building"`;
  - `no absolute paths leak`: the JSON of every response in this file contains no occurrence of the temp root path.
  - `state.test.ts`:
    - `change event after a write`: writing a fixture file emits one `changed` event naming its RelPath, then `index` building → ready;
    - `coalesces a burst of changes`: writing 200 files within 100 ms gives one `changed` event and at most 2 rebuilds;
    - `deleted product gives 404 afterwards`.
- [ ] **Step 2: Run; the tests fail.** **Step 3: Implement.** **Step 4: Run server tests and typecheck; pass.**
- [ ] **Step 5: Commit.** `server: checkout state, watcher, read-only API`

### Task 8: Server: CLI, build and static UI serving

**Files:**
- Create: `packages/server/src/cli.ts`, `test/cli.test.ts`
- Modify: root `package.json`, `packages/server/package.json`

**Interfaces:**
- Produces: the command `tessera --conf <dir> [--port <n>] [--no-watch] [--smartmet <url>]`.
  - `--port` defaults to 8765.
  - `--smartmet` is accepted and stored; the CLI prints "Preview arrives in a later version; --smartmet is ignored for now".
  - A missing or non-directory `--conf`, or one without any of `wms`/`dali`/`csection`, exits with code 2 and a one-line message.
  - A port in use exits with code 1: "Port <n> is in use; try --port <other>".
  - On start the CLI prints `Tessera: http://127.0.0.1:<port>/?token=<token>`, then index progress (`Indexing 812/1761`, at most once per second) and `Index ready in <s> s`.
  - It serves the UI from `packages/ui/dist` (resolved relative to the server's `dist`). If that is missing, it prints "UI not built; run npm run build".
  - SIGINT/SIGTERM close the server and the watchers.
- Root scripts:
  - `build`: core, server, ui, in that order;
  - `start`: `node packages/server/dist/cli.js`;
  - `test`: all workspaces;
  - `typecheck`: all workspaces.
- Root `"bin": { "tessera": "packages/server/dist/cli.js" }`, so `npm link` provides `tessera`. `cli.ts` starts with a `#!/usr/bin/env node` shebang.

- [ ] **Step 1: Write the failing tests** (`cli.test.ts`, spawning the built CLI with `node`; build in `beforeAll`):
  - `rejects a missing conf` (exit 2);
  - `rejects a conf without roots` (exit 2);
  - `prints the URL and serves the API` (a temp fixture and `--port 0`, accepted for tests; parse the printed URL; `GET /api/status` with the token gives 200);
  - `port in use` (exit 1 and the message).
- [ ] **Step 2: Run; the tests fail.** **Step 3: Implement.** **Step 4: Run; pass.** `npm run build && npm test` from the root passes.
- [ ] **Step 5: Commit.** `server: tessera CLI, build and start scripts`

### Task 9: UI: scaffold, API client, routes, layout, tree, search

**Files:**
- Create:
  - `packages/ui/package.json` (name `@tessera/ui`; deps react, react-dom, @codemirror/view, @codemirror/state, @codemirror/lang-json; dev vite, @vitejs/plugin-react, @testing-library/react, jsdom, typescript, vitest, @types/react, @types/react-dom, `@tessera/server` for DTO types only);
  - `packages/ui/index.html`, `vite.config.ts` (dev proxy `/api` → `http://127.0.0.1:8765`; test environment jsdom), `tsconfig.json`;
  - `src/main.tsx`, `src/App.tsx`, `src/api.ts`, `src/route.ts`, `src/styles.css`;
  - `src/components/Tree.tsx`, `src/components/Search.tsx`, `src/components/StatusBar.tsx`;
  - tests `test/route.test.ts`, `test/api.test.ts`, `test/tree.test.tsx`, `test/search.test.tsx`.

**Interfaces:**
- Consumes: the DTOs and routes from Task 7.
- Produces:
  - `src/route.ts`: `type Route = { view: "home" } | { view: "product"; file: string; layer?: number; mode?: "raw" | "resolved" } | { view: "file"; file: string; line?: number } | { view: "problems" }`, with `parseRoute(hash: string): Route` and `formatRoute(r: Route): string`. Hash forms:
    - `#/`
    - `#/product/<encodeURIComponent(file)>?layer=<n>&mode=raw|resolved` (default mode `resolved`)
    - `#/file/<enc>?line=<n>`
    - `#/problems`
  - `src/api.ts`:
    - `initToken(loc: Location, storage: Storage): string | undefined` reads `?token=` and stores it in `sessionStorage` under `tessera.token`, then removes it from the visible URL with `history.replaceState`; otherwise it reads the stored token.
    - `api<T>(path: string, params?: Record<string,string>): Promise<T>` sends `Authorization: Bearer`. A 401 throws `ApiError` with message "Session expired or link incomplete: open the URL printed by tessera".
    - `events(onEvent: (e: EventDto) => void): () => void` uses `EventSource` with `?token=`.
  - Layout:
    - left pane (resizable, 320 px default): the search box above the tree;
    - centre: the current route's view;
    - bottom: a status bar with the checkout path, "Indexing n / N" or "Index ready", and a connection-lost notice when the event stream drops.
    - No right pane until phase 4.
    - Light and dark via `prefers-color-scheme`.
  - Tree: roots → customers → `products/` (nested directories from `name`), `layers/`, and the root's `resources/`.
    - Folders render children only when expanded (1,700+ products).
    - Products show error/warning badges when counts exist.
    - Clicking a product routes to `product`; clicking a file routes to `file`.
    - The current route's item is expanded and highlighted.
  - Search: 200 ms debounce; results grouped by kind, each showing label, field and value. Enter opens the first hit; ↑/↓ move. While indexing it shows "Search is available when indexing finishes (n / N)".

- [ ] **Step 1: Write the failing tests:**
  - `route.test.ts`: `route round-trips unusual names` (`wms/customers/fmi/products/ä ×#%?+.json` with `layer: 2`, `mode: "raw"`); `unknown hash is home`;
  - `api.test.ts`: `token moves from URL to sessionStorage`; `401 gives ApiError with the guidance message`;
  - `tree.test.tsx`: `nested product directories`; `folders render lazily` (collapsed customer: no product rows in the DOM); `badges show counts`; `click routes to product`;
  - `search.test.tsx`: `debounces and renders hits` (fake timers; one fetch for three keystrokes); `indexing message`.
- [ ] **Step 2: Run; the tests fail.** **Step 3: Implement.** **Step 4: Run tests, typecheck and `npm run build -w @tessera/ui`; pass.**
- [ ] **Step 5: Commit.** `ui: scaffold, API client, routes, layout, tree and search`

### Task 10: UI: product view

**Files:**
- Create: `packages/ui/src/components/CodeView.tsx`, `ProductView.tsx`, `Outline.tsx`, `IssueList.tsx`
- Test: `packages/ui/test/codeview.test.tsx`, `test/product.test.tsx`

**Interfaces:**
- Consumes: `ProductDto`, `Route`, `api`, `events`.
- Produces:
  - `CodeView({ text, lineNumbers?: number[], marks?: { from: number; to: number; className: string; title?: string }[], issueLines?: Map<number, IssueDto[]>, tooltip?: (pos: number) => { text: string; link?: string } | undefined, scrollTo?: { line?: number; pos?: number } })`.
    - Read-only CodeMirror 6 with JSON highlighting.
    - `lineNumbers[i]` replaces the gutter number of display line `i + 1`; it carries source line numbers.
    - `issueLines` keys are display lines and get gutter markers (error/warning/info).
    - `tooltip` is a hover tooltip; its link is a clickable hash route.
  - `ProductView`:
    - Header: name, root/customer, the wms layer name.
    - With variants: the note "This file publishes only its variants (N layers)" and a layer selector (route `layer`).
    - A Raw/Resolved toggle (route `mode`).
    - Outline beside the code: each node shows `layer_type` or `tag`, `qid` and `parameter`, plus a marker `inc` / `ref` from `source.via`.
    - Clicking an outline node:
      - in resolved mode, scrolls to `span`;
      - in raw mode, if `source.file` is the product file, scrolls to the display line whose source line is the greatest ≤ `source.line`; otherwise it routes to `file` at `source.line`.
    - Resolved mode hovers show "from `<file>:<line>` (via include/ref/substitution)" with a link to the file view.
    - Raw mode shows source line numbers in the gutter.
    - `IssueList` below: severity, code, message, `file:line` link. Issues located in the shown text also get gutter markers (raw: map `issue.line` through `sourceLines`; resolved: spans whose source matches `file` and `line`).
    - The view refetches when a `changed` event names the product file or any `source.file` it shows.

- [ ] **Step 1: Write the failing tests:**
  - `codeview.test.tsx`: `custom line numbers`; `issue gutter markers`;
  - `product.test.tsx` (mocked `api` returning DTO fixtures):
    - `toggle raw and resolved`;
    - `variant selector and note`;
    - `outline marks included layers` (shows `inc`);
    - `outline click in raw mode routes to the include file at its line`;
    - `shows issues of an unparseable product` (raw text plus a `json-syntax` issue with a working link; no outline; no crash);
    - `refetches on changed event`.
- [ ] **Step 2: Run; the tests fail.** **Step 3: Implement.** **Step 4: Run; pass.**
- [ ] **Step 5: Commit.** `ui: product view with raw/resolved display, outline and source links`

### Task 11: UI: file view and problems view

**Files:**
- Create: `packages/ui/src/components/FileView.tsx`, `ProblemsView.tsx`, `Home.tsx`
- Test: `packages/ui/test/file.test.tsx`, `test/problems.test.tsx`

**Interfaces:**
- Consumes: `FileDto`, `ProblemsDto`, `StatusDto`, `CodeView`, `IssueList`.
- Produces:
  - `FileView`: the compact display (JSON, source line numbers) or the exact text (CSS/SVG/other), with a "Compact / As in file" toggle for JSON.
    - Scrolls to and highlights `line` (via `sourceLines` in compact mode).
    - A "Used by N products" list (product links) and a "Same content as" list (file links), or "available when indexing finishes".
    - Shows issues, and "File too large to display" for `tooLarge`.
  - `ProblemsView`: a table of products with errors/warnings (columns: product, errors, warnings, top codes), sortable by each column, with a code filter; rows link to the product.
  - `Home`: checkout path, root and product counts, index state, a link to Problems, and a short "how to use" line.

- [ ] **Step 1: Write the failing tests:**
  - `file.test.tsx`: `scrolls to line through sourceLines`; `toggle compact and as-in-file`; `used-by links`; `too large message`;
  - `problems.test.tsx`: `sorts by errors`; `filters by code`; `rows link to products`.
- [ ] **Step 2: Run; the tests fail.** **Step 3: Implement.** **Step 4: Run; pass.**
- [ ] **Step 5: Commit.** `ui: file view, problems view, home`

### Task 12: Acceptance against the real checkout

**Files:**
- Create: `packages/server/test/checkout/api.test.ts`; vitest `--mode checkout` config for the server (same opt-in pattern as core; skipped with a clear message without `WMS_CONF`).
- Modify: root `package.json` (script `test:checkout` runs core and server checkout suites).

- [ ] **Step 1: Write the checkout suite** (`createApp` on `WMS_CONF` with `watch: false`):
  - `tree counts`: 1,629 wms, 126 dali and 6 csection products (the phase 1 numbers; if the checkout has changed, compare with `listProducts` instead of the constants);
  - `every product answers`: `/api/product` for every product returns 200, has non-empty `layers`, and every span source is relative. Report the slowest 5 and the total time; each must be < 2 s;
  - `every file under the roots answers 200`;
  - `index ready, search works`: `search?q=temperature` has hits, and the `problems` error total equals the sum of `validateProduct` errors;
  - `checkout untouched`: `git -C $WMS_CONF status --porcelain` and a SHA-256 of every file under the roots are identical before and after the suite.
- [ ] **Step 2: Run** `WMS_CONF=/home/mheiskan/wms-conf npm run test:checkout`; all pass; record the timings in the ledger.
- [ ] **Step 3: Manual check (controller).**
  - `npm run build && npm start -- --conf ~/wms-conf`; open the printed URL in Chrome.
  - Expand the tree; search `harmonie temperature`; open `wms/customers/fmi/products/harmonie/temperature.json` (or the path the search gives).
  - Toggle raw/resolved; hover a resolved value and follow its source link.
  - Open the problems view and confirm the known findings (`style-qid-unmatched` in harmonie temperature; `scale-gap`/`scale-inverted` in `dali/customers/fmi/products/temperature.json`).
  - Save screenshots in the scratchpad.
- [ ] **Step 4: Commit.** `test: phase 2 acceptance over the real checkout`

---

## Out of scope for phase 2 (later phases)

- Editing of any kind: layer JSON editor, schema completion (§4.3), structural actions, scale/styles/variants editors, conflicts, undo (phase 3).
- Preview and the comparison with the server (phase 4).
- Git and linters (phase 5).
- Suggestions (phase 6).
- Parked item kept for phase 3: `interpolatePalette` throwing (palette editing), and the minors in phase1-notes.md "Deferred minors per task" other than the BOM.
