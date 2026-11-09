# Slayer Phases 3–4 — Editing and Preview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the read-only browser into the editor. Users edit layer JSON, layers, colour scales, styles and variants. Every save is a minimal, conflict-checked edit with undo. A preview panel renders the product on a SmartMet Server that reads the same checkout. By default the editor starts that server itself, so `smartmet-layer-editor --conf ~/wms-conf` gives a working preview without further setup.

**Architecture:**
- `core` gains pure functions that turn user intent into `JsonEdit[]`/`CssEdit[]`:
  - compact-text diff;
  - layer structure operations;
  - colour scale operations;
  - variant overrides;
  - the layer schema.
- The server gains one write path. `POST /api/edit` re-reads the file, checks the base hash, applies the edits with `applyJsonEdits`/`applyCssEdits` and writes atomically. It also gains undo/redo, file copy for private includes, and the smartmetd connection: a managed child process or an external URL, behind a restricted preview proxy.
- The UI gains editing in `CodeView`, actions on the outline, the colour scale editor, the styles and variants views, and the preview panel.

**Tech Stack:** as phase 2. New dependency: `@codemirror/autocomplete` for completion. No other new runtime dependencies.

**Spec:** `docs/superpowers/specs/2026-11-07-wms-editor-design.md`. Phase 3 = §10 item 3: editing §4.2–4.8, saving §5, conflicts §7.3. Phase 4 = §10 item 4: preview §6. Earlier rulings: `docs/superpowers/phase1-notes.md` and `docs/superpowers/phase2-notes.md`.

**User requirement (2026-11-09):** "I expect the end result to link to a running server which uses the same wms-conf directory by default as this editor is working on." The user does not test intermediate versions, so the final branch must work end to end.

## Global Constraints

- Work on branch `phase3-editing` from `master`. Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Names: packages `@smartmet-layer-editor/*`; command `smartmet-layer-editor`; UI display name "Slayer".
- Dependencies: exact pins (no `^`/`~`), each published at least 2 weeks before 2026-11-09, i.e. on or before 2026-10-26. This applies to the whole installed tree (phase 2 R8). Install with `npx -y npm@11 install --before=2026-10-26`. `npm audit` must report no high or critical advisories.
- `core`'s main entry stays browser-safe (`test/entry.test.ts`).
- **Never modify `~/wms-conf`.**
  - Unit tests use fixtures.
  - Whole-checkout tests that write work on a temporary copy, made with `cp -a` excluding `.git` and `node_modules`; `node_modules` is symlinked when linters run.
  - The managed smartmetd is pointed at the temporary copy in tests.
  - Only the user's own runs of the command point at `~/wms-conf`.
- **CPU rule** (shared machine): run builds, tests and linters under `nice`, with at most 6 workers (`--maxWorkers=6`). Start a full suite only when the 1-minute load average (`/proc/loadavg`) is 8 or below; otherwise wait. Never run two heavy jobs at once.
- **Kill processes by recorded PID only.** Never use `pkill -f` or `pgrep -f | xargs kill`: the pattern also matches the calling shell.
- Saving (§5): edits are minimal text edits through `applyJsonEdits`/`applyCssEdits`. If those refuse, the save is refused with the reason; there is never a whole-file rewrite fallback. Untouched bytes are preserved.
- Writes (§7.3, §7.4):
  - Every write carries `baseHash` = SHA-256 hex of the file's raw bytes. A mismatch gives HTTP 409.
  - The target must pass the confined path check.
  - Only `.json` and `.css` files under a root (`wms/`, `dali/`, `csection/`) may be written or created.
  - Never under `.git`, never through a symlink, never a directory.
  - Writes are atomic: temporary file in the same directory, `fsync`, `rename`, keeping the original file mode.
  - mtime rule (§6.3): if the new mtime falls in the same whole second as the previous mtime, set it to the previous mtime + 1 s.
- `/api` write routes use POST with a JSON body and the same token/Host/Origin checks as GET. A POST without `Content-Type: application/json` is rejected with 415, which blocks simple-form cross-site posts.
- Security stays as in phase 2: no CORS; CSP unchanged except `img-src 'self' data: blob:` if the preview needs blob URLs.
  - The preview proxy forwards only to the configured smartmetd base URL.
  - It forwards only the paths `/wms` and `/dali`, with GET.
  - It forwards only the request parameters it builds itself; the UI never sends a raw URL.
- Every displayed value still links to its source file and line (§4.1).

## Review Focus

1. **The file changed on disk between load and save** (the user's own editor, `git checkout`). Expected: save refused with 409, the UI offers Reload or Show diff, and nothing is overwritten. Tests: Task 6 Step 1 `conflict`, Task 7 Step 1 `conflict dialog`.
2. **An edit that `applyJsonEdits` cannot express minimally** (duplicate key on the path, a value inside a comment-heavy region). Expected: refused with the reason shown, the file untouched. Tests: Task 6 Step 1 `refused edit leaves file unchanged`, Task 1 Step 1 `comment change refused`.
3. **Editing a value that comes from a shared include, or from a variant.** Expected:
   - the write goes to the source file, not the product;
   - "used by N products" is shown first, with the private copy offered;
   - with a variant selected, the user chooses "all variants" or "this variant only".
   Tests: Task 6 Step 1 `copy for private include`, Task 9 Step 1 `variant edit asks scope`.
4. **The SmartMet Server is not running, is still starting, crashes, or rejects the product.** Expected: editing keeps working, the preview shows the state and the server's error text, and a managed server that crashed can be restarted from the UI. Tests: Task 11 Step 1 `exit is reported`, Task 13 Step 1 `preview shows server error`.
5. **Undo after an external change.** Expected: undo is refused (409) when the file is no longer the text the edit produced, never silently overwriting. Test: Task 6 Step 1 `undo refuses after external change`.

---

## Phase 3 — Editing

### Task 1: core — edits from edited compact text

**Files:** Create `packages/core/src/jsondoc/diff.ts`, `packages/core/test/diff.test.ts`. Modify `packages/core/src/index.ts`.

**Interfaces:**
- Consumes: `parseJsonDoc`, `applyJsonEdits`, `JsonEdit`, `formatCompactMapped` (phase 1–2).
- Produces:
  - `diffJson(before: JsonValue, after: JsonValue, path?: JsonPath): JsonEdit[]`
  - `editsFromCompact(fileText: string, editedCompact: string): { ok: true; edits: JsonEdit[] } | { ok: false; reason: string }`

Semantics:
- `diffJson` returns the fewest path-addressed edits whose application to `before` gives `after`:
  - equal values → `[]`;
  - objects: recurse per key; removed keys → `remove`; new keys → `set` (appended);
  - arrays: equal length → recurse per index; otherwise compute an LCS on deep-equal elements and emit `remove`s (highest index first), then `insert`s (lowest index first), then recurse into the elements kept at equal positions;
  - a type change → `set` of the whole value.
- `editsFromCompact`:
  - parses both texts with comments;
  - refuses with "Comments can only be changed in the file itself" if the edited text's comment list (text and order) differs from the original's;
  - refuses with the parse error, line included, when the edited text does not parse;
  - otherwise returns `diffJson(parse(fileText), parse(editedCompact))`.

- [ ] **Step 1: Write the failing tests** in `diff.test.ts`:
  - `equal → no edits`
  - `changed scalar → one set at its path`
  - `added key → set`; `removed key → remove`
  - `array insert in middle → one insert at index`
  - `array delete → one remove`
  - `type change → set whole value`
  - `round trip`: for a fixture product (with comments, CRLF and a tab-indented variant) and 6 edited compact texts, `applyJsonEdits(file, editsFromCompact(file, edited).edits)` parses to the edited value, and the bytes outside the edited spans are unchanged.
  - `comment change refused`
  - `syntax error refused with line`
- [ ] **Step 2: Run** `nice npx vitest run test/diff.test.ts` in `packages/core`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** `diff.ts` and export both functions from `index.ts`.
- [ ] **Step 4: Run** the test again. Expected: PASS. Then run the full core suite (`nice npm test -w @smartmet-layer-editor/core -- --maxWorkers=6`).
- [ ] **Step 5: Commit** `core: edits from edited compact text`

### Task 2: core — layer schema from the plugin reference

**Files:** Create `packages/core/scripts/gen-schema.ts`, `packages/core/src/schema/layers.json` (generated, committed), `packages/core/src/schema/schema.ts`, `packages/core/test/schema.test.ts`. Modify `packages/core/src/validate/validate.ts`, `packages/core/src/types.ts` (IssueCode), `packages/core/package.json` (script `gen-schema`), `index.ts`.

**Interfaces:**
- Produces:
  - `interface SettingDoc { name: string; type?: string; default?: string; doc: string }`
  - `interface LayerSchema { layerType: string; settings: Record<string, SettingDoc> }`
  - `layerSchema(layerType: string): LayerSchema | undefined`
  - `commonSettings(): Record<string, SettingDoc>`: the "Shared attributes", "Product level attributes", "Views" and "Layers" tables.
  - `settingDoc(layerType: string | undefined, name: string): SettingDoc | undefined`
  - `checkLayerSettings(layer: RObject): Issue[]` with new IssueCodes `schema-unknown-setting` (warning) and `schema-type` (warning).
- Source: `~/hub/brainstorm/plugins/wms/docs/reference.md`. The path is configurable with the env var `WMS_PLUGIN_DIR`, default `~/hub/brainstorm/plugins/wms`.
- Parser rules:
  - Each `#### <Name>Layer` heading defines layer type `<name>`: lower-case `Name` with the `Layer` suffix removed, special cases `NullLayer` → `null` and `IsolabelLayer` → `isolabel`. Check the real layer type strings in `~/hub/brainstorm/plugins/wms/wms/LayerFactory.cpp` and use those; the factory is authoritative.
  - Its `#####` subsections belong to it.
  - Settings rows are HTML `<tr><td>name</td><td>(type)</td><td>default</td><td>description</td>` rows and markdown `| name | type | default | description |` rows. Skip header rows and rows whose first cell is not an identifier-like name (`^[A-Za-z_][\w.-]*$`).
  - Descriptions are stripped of HTML tags.
- `checkLayerSettings`:
  - a member is unknown if it is neither in the layer type's settings nor in the common settings, and is not `layer_type`, `qid`, `tag`, `layers` or `attributes`;
  - an unknown layer type gets no schema warnings;
  - `schema-type` fires only for clear mismatches: the documented type starts with "(string)" and the value is an object or array, or it is "(int)"/"(double)"/"(number)" and the value is a non-numeric string.
- The checks run in `validateProduct` and are reported as warnings (spec §4.3).

- [ ] **Step 1: Write the failing tests**:
  - `parses isoband settings` (`isobands`, `autoqid`, `autoclass` present, with docs);
  - `parses a markdown-table layer`;
  - `unknown setting warns`;
  - `known setting no warning`;
  - `unknown layer_type silent`;
  - `schema is up to date`: runs the generator in memory against `WMS_PLUGIN_DIR` and compares with the committed `layers.json`. It is skipped with a clear message when the reference file is absent.
- [ ] **Step 2: Run** them. Expected: FAIL.
- [ ] **Step 3: Implement** the generator (`npm run gen-schema -w @smartmet-layer-editor/core` writes `layers.json`), `schema.ts` and the validate hook. Run the generator and commit its output.
- [ ] **Step 4: Run** the core suite plus `WMS_CONF=~/wms-conf nice npm run test:checkout -w @smartmet-layer-editor/core`. Report the count of `schema-unknown-setting` warnings over the real checkout, with the 10 most frequent names, in the report file. If one name exceeds 100 occurrences and is a real, undocumented setting the plugin reads (grep the plugin source), add it to an `EXTRA_SETTINGS` table in `schema.ts` with a comment naming the source file.
- [ ] **Step 5: Commit** `core: layer schema from the plugin reference`

### Task 3: core — layer structure operations

**Files:** Create `packages/core/src/edit/layers.ts`, `packages/core/test/layer-ops.test.ts`. Modify `index.ts`.

**Interfaces:**
- Consumes: `parseJsonDoc`, `locatePath`, `JsonEdit`, `applyJsonEdits`.
- Produces (all pure; each returns edits for the product file's own text, or a refusal):
  - `type OpResult = { ok: true; edits: JsonEdit[] } | { ok: false; reason: string }`
  - `addLayer(text: string, parent: JsonPath, index: number, layer: JsonValue): OpResult`. `parent` is a `layers` array path, e.g. `["views",0,"layers"]` or a nested group's `[...,"layers"]`.
  - `duplicateLayer(text: string, layer: JsonPath): OpResult`: inserts a deep copy right after the original. If the copy has a `qid`, the copy's qid gets the suffix `_copy`, or `_copy2`, `_copy3`… until it is unique in the product.
  - `deleteLayer(text: string, layer: JsonPath): OpResult`
  - `moveLayer(text: string, from: JsonPath, toParent: JsonPath, toIndex: number): OpResult`. `toIndex` counts positions in the destination array before the removal. Moving to the same array adjusts the index so that the element lands where the user dropped it. Implemented as `remove` + `insert` with the value read from the document.
  - `addQid(text: string, layer: JsonPath, qid: string): OpResult`: refused if the layer already has a qid or the qid is used elsewhere in the product.
  - `suggestQid(layer: JsonValue, existing: Set<string>): string`: `<layer_type>_<parameter-lowercase-alnum>`, falling back to `<layer_type>`, made unique with `_2`, `_3`…
- A path that does not exist in this file's own text (the layer comes from an include) is refused with "This layer is defined in <file>; open that file to change it". The caller supplies `<file>` from the outline's `SourceRef`; the function returns the code `not-in-file`.

- [ ] **Step 1: Write the failing tests**, one per function: the happy path, plus refusals (`not-in-file`, duplicate qid, move into own descendant refused). Each test applies the edits with `applyJsonEdits` and checks the parsed result and that bytes outside the touched layers are unchanged.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `core: layer structure operations`

### Task 4: core — colour scale operations

**Files:** Create `packages/core/src/edit/scale-ops.ts`, `packages/core/test/scale-ops.test.ts`. Modify `index.ts`.

**Interfaces:**
- Consumes: `Scale`, `Band` (`readScale`), `formatAuto`, `formatFmtDouble`, `interpolatePalette` (OKLCH), `parseColour`/`formatColour`, `CssEdit`, `JsonEdit`.
- Produces `type FileEdits = { file: string; json?: JsonEdit[]; css?: CssEdit[] }[]` (absolute paths, one entry per touched file) and:
  - `splitBand(scale, i, at: number): FileEdits`: band i [lo,hi) becomes [lo,at) and [at,hi). The new band copies the attributes and class. qid/class: when the bands' names follow the scale's naming pattern (detected as in `detectPattern` below), both are renamed with the pattern; otherwise the second band gets `<qid>_b`.
  - `mergeBands(scale, i: number): FileEdits`: merges i and i+1; keeps band i's colour; the limits become [lo_i, hi_{i+1}).
  - `insertBand(scale, i, band: { lo?: number; hi?: number; value?: number; colour?: string }): FileEdits`
  - `shiftLimits(scale, delta: number, from?: number, to?: number): FileEdits`
  - `detectPattern(scale): { qid?: string; className?: string } | undefined`: finds a `{}`-pattern consistent with every band's qid/class under `formatAuto`'s rules (`.` → `,`, `inf`/`-inf`/`nan`), e.g. `Temperature_{}_{}`.
  - `regenerateNames(scale, pattern: { qid?: string; className?: string }): FileEdits`: renames qids/classes. A class rename also renames the CSS rule (`removeRule` + `addRule` with the same declarations, or `setDecl` when the target exists). It is refused if a renamed class is used by another scale (the caller passes the usage index result as `sharedClasses: Set<string>`).
  - `applyPalette(scale, stops: string[], opts?: { from?: number; to?: number }): FileEdits`: sets every band's colour in the range by `interpolatePalette` (OKLCH), written where that band's colour lives:
    - `colourSource` `css` → `setDecl fill` (`stroke` for isolines);
    - `inline` → JSON `set attributes.fill`;
    - `layer`/`none` → JSON `set attributes.fill` on the band.
    Formats with `formatColour(c, "keep")` relative to the old value's style; new values use hex.
  - `copyPalette(target: Scale, source: Scale): FileEdits`: maps source colours to target bands by relative position (band midpoints scaled to each scale's range), then writes as `applyPalette` does.
  - `setBandColour(scale, i, colour: string, which: "fill" | "stroke"): FileEdits`
  - `setGenerator(scale, key: string, value: number): FileEdits`: for `isoline-generator` scales, edits `startvalue`/`endvalue`/`interval` and the like in place (spec §4.5).
- Edits for inline-in-product scales address the band's JSON path from `Band.origin`. If a band's origin is in a different file than the layer's `isobands` include, the edits go to the origin file.

- [ ] **Step 1: Write the failing tests** on fixture scales (isoband file + CSS, inline isolines in a product, generator isolines):
  - `split names follow pattern`, `split without pattern`;
  - `merge`, `insert`, `shift`;
  - `detectPattern Temperature_{}_{}`, `detectPattern none`;
  - `regenerate renames css rules`, `regenerate refuses shared class`;
  - `palette css`, `palette inline`, `copyPalette`;
  - `generator edit`.
  Every case applies the resulting edits with `applyJsonEdits`/`applyCssEdits`, re-reads the scale with `readScale`, checks the expected bands/colours, and checks that `checkScale` adds no new gap/overlap issue.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `core: colour scale operations`

### Task 5: core — styles and variants editing model

**Files:** Create `packages/core/src/edit/variants-edit.ts`, `packages/core/src/edit/styles-model.ts`, tests `variants-edit.test.ts`, `styles-model.test.ts`. Modify `index.ts`.

**Interfaces:**
- Consumes: the variants expansion (`expandWmsLayers`), the style rules (phase 1 R24), the resolved product.
- Produces:
  - `variantTable(productText: string): { columns: string[]; rows: { index: number; values: Record<string, JsonValue> }[] }`. Columns are the union of keys over all variants, ordered `name`, `title`, `abstract`, then the rest alphabetically.
  - `setVariantValue(productText, variantIndex, key: string, value: JsonValue | undefined): OpResult`. `undefined` removes the key.
  - `variantOverrideKey(qid: string, path: JsonPath): string`: `<qid>.<path>`, with the same path syntax the server's `apply_variant` reads (check `JsonTools.cpp`).
  - `styleModel(resolved): { styles: { name: string; title?: JsonValue; overrides: { qid?: string; tag?: string; path: JsonPath; matches?: JsonPath; issue?: IssueCode }[] }[] }`, matching overrides to base layers by qid as in R24.
- Validation reuse: the existing variant and style checks in `validateProduct` supply the issues.

- [ ] **Step 1: Write the failing tests**:
  - `table columns ordered`;
  - `set existing key`, `add key`, `remove key`;
  - `override key format matches server` (fixture: an override written by `variantOverrideKey` is applied by `expandWmsLayers` to the right setting);
  - `style overrides matched by qid`, `unmatched flagged`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `core: variants and styles editing model`

### Task 6: server — write API, conflicts, undo, private copies

**Files:** Create `packages/server/src/write.ts`, `packages/server/src/history.ts`, `packages/server/test/write.test.ts`. Modify `api.ts`, `dto.ts`, `state.ts` (index invalidation after own writes), `security.ts` (POST checks, 415), and the read-only test (now: only `write.ts` writes).

**Interfaces:**
- DTO additions:
  - `FileDto.hash` and `ProductDto.hash`: SHA-256 hex of the raw bytes of the file served (the product file for ProductDto).
  - `interface EditRequest { file: RelPath; baseHash: string; json?: JsonEdit[]; css?: CssEdit[] }`. Exactly one of `json`/`css` is given; the file extension must match.
  - `interface BatchEditRequest { edits: EditRequest[] }`: all files are checked first, then all written. If any check fails, nothing is written. A write failure after the first rename is reported with the list of files already written.
  - `interface EditResponse { files: { file: RelPath; hash: string }[]; undoId: string }`
  - `interface ConflictDto { error: "conflict"; file: RelPath; currentHash: string; currentText?: string }` (409)
  - `interface RefusedDto { error: "refused"; file: RelPath; reason: string }` (422)
  - `interface CopyRequest { from: RelPath; to: RelPath }`: creates `to` with `from`'s bytes; 409 if `to` exists. It can be combined with a following `EditRequest` that repoints the product's `json:` in one batch: `BatchEditRequest.copies?: CopyRequest[]` run first.
  - `interface HistoryDto { undo: { id: string; label: string; files: RelPath[] }[]; redo: { ... }[] }`
- Routes:
  - `POST /api/edit` (BatchEditRequest, with an optional `label`) → EditResponse;
  - `POST /api/undo` → EditResponse;
  - `POST /api/redo` → EditResponse;
  - `GET /api/history` → HistoryDto.
- Undo model (`history.ts`): each batch stores, per file, `{ beforeBytes | absent, afterHash }`.
  - Undo checks that every file's current hash equals `afterHash`; otherwise 409 with that file. It then restores `beforeBytes` (or deletes a file the batch created: the only delete the server ever does, and only of a file it created whose hash is unchanged).
  - Redo is symmetric.
  - A new edit clears the redo stack.
  - History is in memory, per server process, capped at 200 entries.
- Watcher interplay: own writes still produce `changed` events. The UI uses the returned hashes to recognise its own writes.

- [ ] **Step 1: Write the failing tests** against a temporary fixture checkout via `createApp`:
  - `edit json`: bytes as expected; hash returned; other files untouched;
  - `edit css`;
  - `conflict`: file modified after reading → 409 with the current hash, file unchanged;
  - `refused edit leaves file unchanged` (duplicate key) → 422;
  - `batch is all-or-nothing on check failure`;
  - `rejects paths`: outside the checkout, `..`, symlink, `.git/config`, a `.svg` file, a directory, a non-root path such as `package.json` → 400/403, nothing written;
  - `415 without json content type`;
  - `token required`, `cross-site rejected`;
  - `atomic write keeps mode`;
  - `mtime bumped within same second`;
  - `copy for private include`: copy + repoint in one batch; undo removes the copy and restores the product;
  - `undo/redo round trip byte-identical`;
  - `undo refuses after external change`;
  - `index and product views reflect the write`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the server suite. Expected: PASS.
- [ ] **Step 5: Commit** `server: write API with conflicts, undo and private copies`

### Task 7: UI — editing in CodeView, save, conflicts, undo

**Files:** Modify `packages/ui/src/components/CodeView.tsx`, `FileView.tsx`, `ProductView.tsx`, `api.ts`, `App.tsx`, `styles.css`. Create `packages/ui/src/edit/session.ts` (save, conflict and history client), `packages/ui/src/components/ConflictDialog.tsx`, `UsageDialog.tsx`, tests `edit.test.tsx`.

**Behaviour:**
- **Editable views.** The Raw tab of a product and the compact view of a JSON file become editable (CodeMirror `editable`, with an undo history inside the editor until saved).
  - A dirty marker appears; **Save** (Ctrl/Cmd-S) runs `editsFromCompact(originalText, editorText)`. Refused → the reason is shown inline. Otherwise `POST /api/edit` with the hash the view was loaded with.
  - After a save, the view reloads from the server, keeping the cursor line.
  - CSS files are edited in exact-text mode. Their save sends `css` edits computed by a line diff: if the only changes are declaration values of class rules, the edits are `setDecl`; otherwise the save is refused with "Edit this CSS change in a text editor; only declaration values can be changed here". Make that rule explicit in the UI hint.
- **Resolved tab** stays read-only.
- **Conflict (409):** `ConflictDialog` offers **Reload** (discard my edit) or **Show diff**: a two-column line diff of the current file vs my edited text, computed in the UI with a small LCS line diff (no dependency).
- **Shared file (§4.8).** Before the first edit of a file whose `usedBy` has more than 1 product, `UsageDialog` lists the users. It offers:
  - **Edit the shared file**;
  - **Make a private copy for this product**: only from a product view; the copy name is `<dir>/<name>-<product-basename>.json`, the user can edit the name; one batch copies and repoints the `json:` value.
- **External change while dirty.** A `changed` event for the open file whose new hash differs from the loaded hash shows a banner: "Changed on disk — Reload / Keep editing (save will conflict)".
- **Undo/Redo buttons** in the status bar call `/api/undo` and `/api/redo`, with labels from `/api/history`. Ctrl-Z inside an editor stays CodeMirror's local undo.
- **Leaving with unsaved edits:** navigation asks (in-page confirm component, not `window.confirm`), and `beforeunload` is set while dirty.

- [ ] **Step 1: Write the failing tests** (jsdom, mocked api):
  - `save sends minimal edits`, `save refused shows reason`;
  - `conflict dialog` (reload and diff);
  - `usage dialog for shared file`, `private copy batch`;
  - `external change banner`;
  - `undo button calls api`;
  - `css value edit saves setDecl`, `css structural edit refused`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the UI suite. Expected: PASS.
- [ ] **Step 5: Commit** `ui: editing with save, conflicts, shared files and undo`

### Task 8: UI — schema completion and setting docs; structural actions

**Files:** Modify `packages/ui/package.json` (`@codemirror/autocomplete` pinned), `CodeView.tsx`, `Outline.tsx`, `ProductView.tsx`. Create `packages/ui/src/edit/completion.ts`, `packages/ui/src/components/LayerActions.tsx`, tests `completion.test.ts`, `layer-actions.test.tsx`.

**Behaviour:**
- **Completion.** In a JSON object whose `layer_type` is known, completion of member names uses `layerSchema` + `commonSettings`, with docs. Hovering a member name shows its `SettingDoc` in a tooltip. Inside a `"json:…"` string, completion lists include candidates in the server's lookup order, using a new `GET /api/includes?product=<rel>&prefix=<text>` route. Add that route in this task, implemented with core `resolveJsonInclude` and the tree listing. Each candidate says which file the server would pick.
- **Structural actions.** Outline nodes whose `source.file` is the product itself get a menu: Add layer (a type picker from the schema; the inserted skeleton is `{ "layer_type": "<type>" }`), Duplicate, Delete, Move up/down, Move to group/view (a picker), Add qid (prefilled with `suggestQid`). Each sends the core op's edits as one batch with a label such as "Delete layer isoband_temperature". Nodes from includes show "Defined in <file>", with a link instead of the menu. Delete shows the layer's compact JSON in an in-page confirm.

- [ ] **Step 1: Write the failing tests**:
  - `member completion for isoband`, `doc tooltip`;
  - `json: completion lists lookup order`;
  - `duplicate sends edits`, `delete confirms`;
  - `include node shows link not menu`;
  - `add qid prefilled`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `ui: schema completion and layer actions`

### Task 9: UI — colour scale editor, styles view, variants table

**Files:** Create `packages/ui/src/components/ScaleEditor.tsx`, `ColourBar.tsx`, `StylesView.tsx`, `VariantsTable.tsx`, tests `scale-editor.test.tsx`, `styles-view.test.tsx`, `variants.test.tsx`. Modify `ProductView.tsx`, `FileView.tsx`, `api.ts`. Server: add `GET /api/scale?product=<rel>&layer=<jsonpath>` and `GET /api/scale?file=<rel>` (an isoband/isoline file with the CSS the products using it name). The CSS is chosen from the first `usedBy` product, with a selector when users disagree. The route returns `ScaleDto` (bands with lo/hi/value/qid/class/fill/stroke/alpha/colourSource, plus origins as `SourceRef`, scale issues, and the CSS file and its `usedBy`).

**Behaviour:**
- **ScaleEditor** opens from an isoband/isoline layer in the outline and from isoband/isoline files.
  - The band table has editable cells for limits, qid and class. The colour is a swatch, with `<input type="color">` plus an alpha number.
  - A to-scale vertical `ColourBar` sits alongside.
  - Toolbar: Split (asks for the value), Merge with next, Insert, Shift, Regenerate names (pattern prefilled by `detectPattern`), Apply palette (2–5 stops), Copy palette from… (a scale picker via search), and generator fields for generator isolines.
  - Each operation sends `FileEdits` as one batch with a label.
  - Live checks come from `checkScale`.
  - Editing a CSS file used by other products first shows the UsageDialog (Task 7).
- **StylesView** (wms products with `styles`): for each style, its overrides next to the matched base layers, with unmatched qids flagged. The edit buttons open the override in the Raw editor at its line.
- **VariantsTable** (products with `variants`): rows per variant, columns from `variantTable`, editable cells via `setVariantValue`. Selecting a row selects that variant in the product view (the existing layer selector).
  - **Variant scope:** while a variant is selected, saving an edit to a base-layer value asks **All variants** (edit the base) or **This variant only** (write `variantOverrideKey(qid, path)` into the variant). If the layer has no qid, offer Add qid first.

- [ ] **Step 1: Write the failing tests**:
  - `renders bands with swatches and bar`;
  - `split sends batch`, `palette sends css edits`;
  - `shared css asks first`;
  - `styles show unmatched`;
  - `variants table edit`, `variant edit asks scope`.
  Server: `scale route returns bands`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the UI and server suites. Expected: PASS.
- [ ] **Step 5: Commit** `ui: colour scale editor, styles view, variants table`

### Task 10: Whole-checkout editing acceptance (temporary copy)

**Files:** Create `packages/server/test/checkout/edit.test.ts`. Modify `packages/core/test/checkout/*` if a shared copy helper fits there.

Opt-in via `WMS_CONF` (as `test:checkout`).
- The test makes a temporary copy of the checkout (`cp -a`, excluding `.git` and `node_modules`), symlinks `node_modules` from `WMS_CONF`, and starts the app on the copy.
- Through the HTTP API (as the UI does), it applies:
  - a colour change in a CSS-coloured isoband scale;
  - a band split;
  - an added layer;
  - a qid rename;
  - a variant override;
  - a private copy of a shared include;
  - each undone again.
- Assertions:
  - (a) each edit changes exactly the expected bytes (diff against the copy's original);
  - (b) the repository's own linters report no new problems for the touched files: `npx eslint <files>` and `npx stylelint <files>`, run in the copy, under `nice`;
  - (c) after undoing all, the copy is byte-identical to the original;
  - (d) `~/wms-conf` is byte-identical before and after the test (hash of `git ls-files` content and `git status --porcelain`).

- [ ] **Step 1: Write the test.**
- [ ] **Step 2: Run** `WMS_CONF=~/wms-conf nice npm run test:checkout`. Expected: PASS. Record timings in the report.
- [ ] **Step 3: Commit** `server: whole-checkout editing acceptance on a copy`

## Phase 4 — Preview against a SmartMet Server

Findings from a probe on this machine (2026-11-09), recorded in `docs/superpowers/smartmetd-probe/` (copied from the probe: `FINDINGS.md` and the working config files):
- A local `smartmetd` with the WMS and Dali roots pointed at the checkout starts in about 4 s and uses about 1 GB of RSS.
- The command is `LD_PRELOAD=/usr/share/smartmet/engines/grid.so smartmetd --configfile <dir>/reactor.conf --port <p>`.
  - The preload is needed: the installed wms.so needs a grid engine symbol when no grid engine is configured.
  - Use the preload only if that file exists.
- Engines: querydata, contour, gis, geonames (`mock = true`) and avi. Avi is unconditional in the installed Dali plugin and uses the avi test DB.
- wms.conf:
  - `root` = absolute Dali root, `wms.root` = absolute WMS root;
  - `templatedir = "/usr/share/smartmet/wms"`;
  - `authenticate = false`, `observation_disabled = true`, `gridengine_disabled = true`;
  - a writable `cache.directory`;
  - `wms.get_capabilities.update_interval = 15`, to limit idle CPU.
- Data on this machine: only `/usr/share/smartmet/test/data` (2008-era querydata). Most real products fail with "Unknown producer" or missing `esri.*` tables in the test gis DB.
  - The editor must therefore let the user substitute their own engine configs, for real data and the real gis DB.
  - The editor must show the server's error text clearly: WMS returns a ServiceException XML; Dali returns 400 with the error only in the `X-Dali-Error` header.
- Edits reach renders without a restart:
  - WMS product JSON: immediately;
  - CSS and Dali files: within about 10–12 s (file cache re-check);
  - new WMS layers appear in GetCapabilities only after about 35 s (a 30 s response cache).
  So the preview uses GetMap and /dali directly, and does not wait for GetCapabilities.

### Task 11: server — SmartMet Server connection (managed child or external)

**Files:** Create `packages/server/smartmetd/` with templates `reactor.conf.in`, `wms.conf.in`, `querydata.conf`, `gis.conf.in`, `geonames.conf`, `contour.conf`, `avi.conf` and the `gis/` CRS files, adapted from the probe. Create `packages/server/src/smartmetd.ts` and `packages/server/test/smartmetd.test.ts`. Modify `cli.ts` and `app.ts`; add `SmartmetStatusDto` to `dto.ts`; add the `smartmet` field to `StatusDto`; add `/api/smartmet/*` routes in `api.ts`. Add `packages/server/smartmetd` to the published files.

**Interfaces:**
- CLI (§10 packaging, as amended by the user requirement):
  - default: **managed**. Generate a config whose WMS root is `<conf>/wms` and Dali root `<conf>/dali` (only roots that exist), choose a free port on 127.0.0.1, spawn `smartmetd`, and use it for the preview;
  - `--smartmet <url>`: use an external server instead, e.g. a developer server with real data. Nothing is spawned, and the status shows "external: roots not verified";
  - `--no-smartmet`: no preview;
  - `--smartmet-engines <dir>`: files in that directory (`querydata.conf`, `gis.conf`, `geonames.conf`, `avi.conf`, `contour.conf`) replace the generated ones, so users with real data or a real gis DB get working previews. Its relative paths resolve against that directory;
  - `--smartmetd <path>`: the binary, default `smartmetd` on PATH, else `/usr/sbin/smartmetd`.
- The CLI prints `SmartMet Server: managed on http://127.0.0.1:<p> (roots <conf>/wms, <conf>/dali)`, or `external <url>`, or `off`. If the binary is missing, it prints the reason and runs without a preview; the editor itself must start.
- `class SmartmetManager`:
  - `start(): Promise<void>`, `stop(): Promise<void>` (SIGTERM, then SIGKILL after 5 s), `restart()`;
  - `status(): SmartmetStatusDto`;
  - `baseUrl(): string | undefined`;
  - `onChange(listener)`.
- `SmartmetStatusDto = { mode: "managed" | "external" | "off"; state: "starting" | "ready" | "exited" | "unreachable" | "off"; url?: string; roots?: RelPath[]; pid?: number; exitCode?: number | null; log?: string[]; reason?: string }`. `log` holds the last 40 lines of the child's output, with absolute checkout paths replaced by `<checkout>`.
- Generated files and logs go in `fs.mkdtempSync(path.join(os.tmpdir(), "smartmet-layer-editor-smartmetd-"))` with mode 0700, removed on stop.
  - The checkout itself is never written.
  - The cache directory is inside that temporary directory.
- Readiness: poll `GET /wms?service=WMS&request=GetCapabilities&version=1.3.0` (or `/dali` when there is no WMS root) every 500 ms, for up to 60 s. Exit or timeout → `exited` with the log.
- An external URL is health-checked every 10 s → `ready`/`unreachable`.
- The child runs with `nice -n 10` when `SLAYER_NICE=1` (set by the tests), and is always stopped when the editor exits: SIGINT, SIGTERM, `process.on("exit")`.
- Routes:
  - `GET /api/smartmet` → SmartmetStatusDto;
  - `POST /api/smartmet/restart` (managed only).
  - Status changes are sent as SSE `{ type: "smartmet", status }` (add to `EventDto`).

- [ ] **Step 1: Write the failing tests**:
  - with a fake `smartmetd` script (a Node script that serves the readiness URL, or exits with code 3 and some output):
    - `managed start ready`;
    - `exit is reported` (state exited, exitCode 3, log lines with `<checkout>`);
    - `restart`;
    - `stop kills child`;
    - `missing binary → off with reason, editor runs`;
  - `generated config points at the checkout roots and a temp cache`;
  - `engine overrides replace generated files`;
  - `external unreachable`;
  - `CLI prints the smartmet line`.
  - Opt-in `SMARTMETD_REAL=1`: `real smartmetd starts and answers GetCapabilities` against a fixture checkout copy.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the server suite, plus `SMARTMETD_REAL=1` once when the load average is 8 or below. Expected: PASS.
- [ ] **Step 5: Commit** `server: managed or external SmartMet Server`

### Task 12: server — preview proxy and server comparison

**Files:** Create `packages/server/src/preview.ts`, `packages/server/test/preview.test.ts`. Modify `api.ts`, `dto.ts`, and `security.ts` if the CSP needs `blob:`.

**Interfaces:** All routes require the token. They build the upstream URL themselves from validated parameters, and only `/wms` and `/dali` on `baseUrl()` are ever requested. They time out after 30 s. With no server they answer 503 with `{ error: "no-server", status }`.
- `GET /api/preview/map?product=<rel>&variant=<name>&style=<name>&time=<iso>&elevation=<n>&width=<px>&height=<px>&format=png|svg`:
  - WMS product: `GetMap`, version 1.3.0, layer `wmsLayerName` (or the variant's `name`), `STYLES`, `TIME`, `ELEVATION`, `CRS=EPSG:3857`, `BBOX` from the layer's capabilities bounding box if listed, else from the product's own `projection` (`bbox`/`cx,cy,resolution`), else Europe `-1500000,4000000,5000000,11500000`.
  - Dali product: `/dali?customer=<c>&product=<path without .json>&type=png&time=<YYYYMMDDHHMI>`.
  - Response: the image bytes with their content type. On upstream error: 502 `{ error: "server", status, text }`. The text comes from the WMS ServiceException or from `X-Dali-Error`, with the absolute checkout path replaced by `<checkout>`.
- `GET /api/preview/legend?product=…&style=…`: WMS `GetLegendGraphic` for the layer; 404 when the server has none.
- `GET /api/preview/options?product=<rel>&variant=`: `{ times?: string[]; defaultTime?: string; elevations?: number[]; styles?: { name: string; title?: string }[]; listed: boolean; note?: string }`, from GetCapabilities (cached per server URL for 30 s). When the layer is not listed: `listed: false`, note "New layers appear in the server's capabilities about 30 s after saving; enter a time by hand meanwhile."
- `GET /api/preview/cnf?product=<rel>&variant=&stage=1..4`: the server's resolution of the product as JSON (wms `type=cnf` / dali `type=cnf`; check the plugin source for the exact parameters), returned together with core's `resolveProduct` result for the same stage: `{ server: JsonValue; core: JsonValue; equal: boolean }`.

- [ ] **Step 1: Write the failing tests** with a fake upstream (a Fastify instance on an ephemeral port):
  - `wms map url built`, `dali map url built`;
  - `upstream ServiceException → 502 text`, `X-Dali-Error surfaced`;
  - `checkout path redacted`;
  - `no server → 503`;
  - `options listed/unlisted`;
  - `cnf comparison equal and different`;
  - `cannot reach other paths or hosts` (parameters with `../`, absolute URLs or CRLF are rejected or encoded);
  - `token required`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `server: preview proxy and server comparison`

### Task 13: UI — preview panel

**Files:** Create `packages/ui/src/components/PreviewPanel.tsx`, `ServerStatus.tsx`, test `preview.test.tsx`. Modify `App.tsx` (three-column layout §4.1: tree | editor | preview, with a collapsible right column), `ProductView.tsx`, `StatusBar.tsx`, `api.ts`, `styles.css`.

**Behaviour:**
- **Product views show the preview** of the product, or of the selected variant or style.
  - Map image, with the legend beside it when available.
  - Time and level selectors filled from `/api/preview/options`, with a manual time field when the layer is unlisted, plus the note.
  - Format PNG/SVG.
  - The map refreshes after a save of this product or of any file it uses, debounced by 1 s. Because CSS and Dali files take up to 12 s to reach the server, a "may still show the old version for ~10 s" hint appears, with an automatic second refresh at 12 s.
- **Before/after:** the first image of the edit session is kept, and a toggle switches between it and the current image.
- **Server comparison:** an "As the server sees it" tab shows `/api/preview/cnf` for a stage (1–4) as a line diff between the server and core when they differ, or "identical".
- **ServerStatus** in the status bar: "SmartMet Server: ready / starting / stopped (exit 3) / external / off". Clicking it shows the log lines and the reason; for a managed server, a Restart button.
- **Errors:** the panel shows the server's error text verbatim and suggests `--smartmet-engines` when the text says "Unknown producer" or a database table is missing.

- [ ] **Step 1: Write the failing tests**:
  - `preview shows image and legend`;
  - `preview shows server error` (text + hint);
  - `refresh after save`;
  - `before/after toggle`;
  - `unlisted layer manual time`;
  - `cnf diff`;
  - `status restart button`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `ui: preview panel and server status`

### Task 14: End-to-end acceptance with a real SmartMet Server, docs

**Files:** Create `packages/server/test/checkout/preview.test.ts`. Modify `README.md`, the spec (§6.1, §10 packaging, Decisions "Preview"), `docs/superpowers/phase3-notes.md` (created by the controller).

- The test is opt-in, with `WMS_CONF` and `SMARTMETD_REAL=1`. On a temporary copy of the checkout:
  - start the app with a managed server and wait for ready;
  - GetMap `fmi:ecmwf:europe:precipitation` at `2008-08-05T12:00:00Z` through `/api/preview/map` → 200 PNG;
  - change that product's isoband CSS colour through `/api/edit` → within 20 s the PNG bytes differ;
  - undo → the copy is byte-identical again;
  - `/dali?customer=monitor&product=monitor-test` → 200;
  - an unknown-producer product → 502 with text;
  - kill the smartmetd child by its PID → status `exited` → `POST /api/smartmet/restart` → ready;
  - stop the app → no smartmetd child is left (check the PID);
  - `~/wms-conf` is byte-identical.
- **README:**
  - the opening says Slayer is an editor;
  - document the preview: the managed server by default, `--smartmet`, `--no-smartmet`, `--smartmet-engines`;
  - explain why previews need real data and how to point the engines at it;
  - the requirements now include SmartMet Server RPMs (`smartmet-server`, `smartmet-plugin-wms`, engines) for the preview;
  - add a status section.
- **Spec:** §2 Preview and §6.1 say the editor manages a local smartmetd on the same checkout by default.

- [ ] **Step 1: Write the test.**
- [ ] **Step 2: Run** it with the load average at 8 or below. Expected: PASS.
- [ ] **Step 3: Update the docs.**
- [ ] **Step 4: Commit** `acceptance: editing and preview with a real SmartMet Server; docs`
