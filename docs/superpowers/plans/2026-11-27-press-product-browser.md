# Press Product Browser Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A page that shows a Dali customer's press products as cards with server-rendered previews (current forecast by default), and a Clone… that makes a demo copy in the same customer.

**Architecture:** The server lists press products and renders PNG thumbnails through the existing Dali preview upstream, caching them on disk by file, file hash and forecast hour, at most three renders at a time. The UI page fetches the list, requests thumbnails lazily as cards scroll into view, and clones through the existing batch `create` write.

**Tech Stack:** TypeScript monorepo (packages core / server / ui), Fastify, React, Vitest + Testing Library.

**Spec:** `docs/superpowers/specs/2026-11-27-press-product-browser-design.md`

## Global Constraints

- Nothing pushed; commit on `dalipress` after tests and typecheck pass (`npx tsc --noEmit -p .` and `npx vitest run` in each touched package).
- Cache directory: `$XDG_CACHE_HOME/smartmet-layer-editor/thumbnails/` (default `~/.cache/smartmet-layer-editor/thumbnails/`).
- Cache key: file, the file's sha256, the time rounded down to the hour (absent time: the current hour, UTC).
- At most 3 thumbnail renders upstream at a time.
- Failure answers cached for 5 minutes; cache files older than 7 days pruned at start-up.
- Demo copy: default folder `products/demos`, default title `<source title> (demo)`, `template.from` removed, created with the batch `create` (never overwrites), opened in the Press view.
- Every editor mode gets "?" help: help topic `press-browse`.

## Review Focus

- A product edited after its thumbnail was cached: the next request renders again (key includes the hash). → Task 3 test `a changed file is a miss`.
- No SmartMet server configured: every card shows the no-server text instead of spinning forever. → Task 4 test `no server: 503 no-server`.
- Clone to a name that exists: refused by the write path; the dialog shows the reason and stays open, the existing file untouched. → Task 6 test `an existing name is refused and the dialog stays`.
- "now" across an hour boundary: a new hour is a new key, an hour-old thumbnail is not shown as current. → Task 3 test `the current hour is part of the key`.
- 60 cards at once: only cards in view request thumbnails, and the server never runs more than 3 renders. → Task 3 test `the limiter runs at most 3` and Task 5 test `only visible cards fetch`.

---

### Task 1: Demo copy edits (core)

**Files:**
- Modify: `packages/core/src/press/create.ts` (next to `fromTemplateEdits`)
- Modify: `packages/core/src/index.ts`, `packages/core/test/entry.test.ts` (export list)
- Test: `packages/core/test/press-create.test.ts`

**Interfaces:**
- Produces: `demoCopyEdits(product: JsonValue, title: string): JsonEdit[]` — `set ["title"]`, plus `remove ["template","from"]` when the product has `template.from`.

- [ ] **Step 1: Write the failing test** `it("a demo copy: its own title, no template.from")`:
  `demoCopyEdits({ title: "a", template: { from: "x.json", fields: [] } }, "b")` equals `[{ op: "set", path: ["title"], value: "b" }, { op: "remove", path: ["template", "from"] }]`;
  `demoCopyEdits({ title: "a" }, "b")` equals `[{ op: "set", path: ["title"], value: "b" }]`.
- [ ] **Step 2:** `cd packages/core && npx vitest run test/press-create.test.ts` — FAIL (not exported).
- [ ] **Step 3:** Implement and export `demoCopyEdits`; add `"demoCopyEdits"` to the entry test list.
- [ ] **Step 4:** Run the test file and `npx tsc --noEmit -p .` — PASS.
- [ ] **Step 5:** Commit `press: demoCopyEdits (a demo copy of a press product: its own title, no template.from)`.

### Task 2: Press product listing (server)

**Files:**
- Modify: `packages/server/src/press.ts` (function + route in `registerPressApi`)
- Modify: `packages/server/src/dto.ts`
- Test: `packages/server/test/press.test.ts`

**Interfaces:**
- Consumes: `readProducts(co, customer, true)` (already in press.ts: press products only, with `hash`).
- Produces:
  - `interface PressProductsDto { customer: string; products: { file: RelPath; hash: string; name: string; folder: string; title?: string; page?: { width: number; height: number; unit: string }; template?: boolean }[] }` — `name` below `products/` without `.json`; `folder` the directory part of `name` (`""` at the top); sorted by `name`.
  - `pressProducts(co: Checkout, customer: string): PressProductsDto | undefined` (undefined: no such Dali customer).
  - `GET /api/press/products?customer=` — 400 on a bad customer name, 404 on an unknown one (as `/api/press/templates`).

- [ ] **Step 1: Write the failing tests** in press.test.ts using its fixture:
  `it("lists the press products with folder, title and page size; plain Dali products are left out")` — a fixture with `products/a.json` (press, title "A", `press.page {width:448,height:425,unit:"pt"}`), `products/converted/b.json` (press), `products/plain.json` (no press block): names `["a", "converted/b"]`, folders `["", "converted"]`, `a.page` = `{width:448,height:425,unit:"pt"}`, `a.title` = "A".
  `it("the route: 400 for a bad customer, 404 for an unknown one")`.
- [ ] **Step 2:** `cd packages/server && npx vitest run test/press.test.ts` — FAIL.
- [ ] **Step 3:** Implement `pressProducts` and the route; add the DTO.
- [ ] **Step 4:** Run press.test.ts and tsc — PASS.
- [ ] **Step 5:** Commit `press: GET /api/press/products (the press products of a customer: folder, title, page size)`.

### Task 3: Thumbnail cache and render limiter (server)

**Files:**
- Create: `packages/server/src/thumbnails.ts`
- Test: `packages/server/test/thumbnails.test.ts`

**Interfaces:**
- Produces:
  - `thumbnailDir(env: NodeJS.ProcessEnv): string` — `$XDG_CACHE_HOME/smartmet-layer-editor/thumbnails`, else `~/.cache/...`.
  - `class ThumbnailCache { constructor(dir: string, now?: () => number); key(file: string, hash: string, time: Date | undefined): string; get(key: string): { png: Buffer } | { error: PreviewErrorDto } | undefined; putPng(key: string, png: Buffer): void; putError(key: string, error: PreviewErrorDto): void; prune(maxAgeMs: number): void }`
    - key: sha256 of `file`, `hash` and the ISO hour (`time` floored to the hour, else `now()` floored), hex; files `<key>.png` / `<key>.error.json`.
    - an error entry older than 5 min (by `now()` vs. its written time) is a miss.
  - `class Limiter { constructor(max: number); run<T>(fn: () => Promise<T>): Promise<T> }` — FIFO, at most `max` running.

- [ ] **Step 1: Write the failing tests** (tmp dir via `fs.mkdtempSync(os.tmpdir())`):
  - `it("a stored PNG is a hit; a changed file is a miss")` — putPng(key(f,"h1",t)) then get(key(f,"h1",t)) returns the bytes; get(key(f,"h2",t)) undefined.
  - `it("the current hour is part of the key")` — with `now` 10:59Z and then 11:00Z, `key(f,h,undefined)` differs; times 10:05Z and 10:55Z give the same key.
  - `it("a failure is remembered for 5 minutes")` — putError at t0; get at t0+4 min returns `{ error }`; at t0+6 min undefined.
  - `it("prune removes files older than the age")` — set an old mtime with `utimesSync`; it is gone after `prune(7 days)`, a new one stays.
  - `it("the limiter runs at most 3")` — 10 tasks with deferred promises; the running count never exceeds 3 and all 10 resolve in order of start.
  - `it("thumbnailDir follows XDG_CACHE_HOME")`.
- [ ] **Step 2:** `npx vitest run test/thumbnails.test.ts` — FAIL.
- [ ] **Step 3:** Implement `thumbnails.ts` (node `fs`, `crypto`; create the dir on first write).
- [ ] **Step 4:** Run the test file and tsc — PASS.
- [ ] **Step 5:** Commit `press: thumbnail cache (file, hash, forecast hour) and a render limiter`.

### Task 4: Thumbnail route (server)

**Files:**
- Modify: `packages/server/src/preview.ts` (route inside `registerPreviewApi`, reusing `target`, `fetchUpstream`, `serverError`/`errorText`, `daliTime`, `timeParam`); `PreviewOptions` gains `thumbnailDir?: string`
- Modify: `packages/server/src/api.ts` (pass `thumbnailDir(process.env)` unless set; prune 7 days at start-up)
- Test: `packages/server/test/preview.test.ts` (its mocked upstream)

**Interfaces:**
- Consumes: Task 3 `ThumbnailCache`, `Limiter`, `thumbnailDir`.
- Produces: `GET /api/press/thumbnail?product=<rel>&time=<iso>&refresh=1` → `image/png`, or the preview error body `PreviewErrorDto` (502 server error, 503 no-server, 404 product not found, 400 for a non-Dali product). Upstream: `/dali?customer&product&type=png[&time]`. Hash: sha256 of the product file as read now.

- [ ] **Step 1: Write the failing tests:**
  - `it("renders a press product once and serves it from the cache")` — two requests, the mocked upstream sees one `/dali` call with `type=png`; both answers are the PNG bytes.
  - `it("refresh=1 renders again")`.
  - `it("an upstream error is answered with its text and not retried for 5 minutes")`.
  - `it("no server: 503 no-server")`.
  - `it("a WMS product: 400")`.
- [ ] **Step 2:** `npx vitest run test/preview.test.ts` — FAIL.
- [ ] **Step 3:** Implement the route and the api.ts wiring (one `Limiter(3)` per app).
- [ ] **Step 4:** Run the whole server suite and tsc — PASS.
- [ ] **Step 5:** Commit `press: GET /api/press/thumbnail (cached PNG previews, three renders at a time)`.

### Task 5: The browser page (UI)

**Files:**
- Create: `packages/ui/src/components/PressBrowse.tsx`
- Modify: `packages/ui/src/route.ts` (`{ view: "press-browse"; customer?: string }`, `#/press-browse?customer=`), `App.tsx`, `components/Home.tsx`, `components/PressView.tsx` (Press panel links), `components/PressNewProduct.tsx` (a line "Start from an existing product: Browse press products"), `help/topics.ts` (topic `press-browse`), `styles.css`
- Test: `packages/ui/test/press-browse.test.tsx`, `packages/ui/test/route.test.ts`

**Interfaces:**
- Consumes: `GET /api/press/products` (Task 2), `GET /api/press/thumbnail` (Task 4) via `getBlob`; `formatRoute`.
- Produces: `PressBrowse({ tree, customer? })`; each card has `aria-label` = the product name; the selected card's panel has buttons "Open" and "Clone…" (Task 6 adds the dialog).

- [ ] **Step 1: Write the failing tests:**
  - `it("lists the cards of the customer, filtered by folder and text")` — mock api: two products in `""` and `converted`; folder select "converted" leaves one card; filter "iisalmi" matches the title.
  - `it("only visible cards fetch")` — mock `IntersectionObserver`; before intersecting no `getBlob` call; after, one call with `{ product: file }` and no `time` (now); with time set, `time` carries the ISO value.
  - `it("a failed thumbnail shows the server's text")`.
  - `it("Render again asks with refresh=1")`.
  - `it("Open goes to the Press view of the product")`.
  - route.test: `#/press-browse?customer=press` round-trips.
- [ ] **Step 2:** `cd packages/ui && npx vitest run test/press-browse.test.tsx test/route.test.ts` — FAIL.
- [ ] **Step 3:** Implement the page: customer select (Dali customers from the tree), folder select (from the listing), filter, time ("now" or a `datetime-local`), Render again; cards in a CSS grid (thumbnail via object URL, revoked on unmount; "rendering…"; error text), a side panel with the large thumbnail and Open / Clone…; `useHelpTopic("press-browse")`; links in Home, the Press panel and New press product.
- [ ] **Step 4:** Run the UI suite and tsc — PASS.
- [ ] **Step 5:** Commit `press: browse a customer's press products with previews (#/press-browse)`.

### Task 6: Clone… (UI)

**Files:**
- Modify: `packages/ui/src/components/PressBrowse.tsx` (dialog `CloneDialog`)
- Modify: `packages/ui/src/help/topics.ts` (row in `press-browse`)
- Test: `packages/ui/test/press-browse.test.tsx`

**Interfaces:**
- Consumes: Task 1 `demoCopyEdits`, core `productNameProblem`, `api("/api/file", { file })` for the source text, `saveBatch({ edits: [{ file, baseHash: "", create: text, json }], label })` as in PressNewProduct, `formatRoute({ view: "product", file, mode: "press" })`.

- [ ] **Step 1: Write the failing tests:**
  - `it("Clone… creates a demo copy with its title and opens it")` — defaults: folder `products/demos`, title `<title> (demo)`; Create posts one edit with `create` = the source text, `json` = `demoCopyEdits(source, title)`, file `dali/customers/press/products/demos/<name>.json`; then the location is the Press view of the new file.
  - `it("a bad name blocks Create")` — "a b" shows the `productNameProblem` text, no post.
  - `it("an existing name is refused and the dialog stays")` — the batch answers refused; the reason shows, the dialog stays open.
- [ ] **Step 2:** Run press-browse.test.tsx — FAIL.
- [ ] **Step 3:** Implement `CloneDialog`.
- [ ] **Step 4:** Run the UI suite and tsc — PASS.
- [ ] **Step 5:** Commit `press: Clone… a press product as a demo copy (products/demos, its own title, opened in the Press view)`.

### Task 7: In the running app

- [ ] **Step 1:** `npm run build`; restart Slayer (task blb4j80xa: stop and start it with the same command).
- [ ] **Step 2:** In Chrome, `#/press-browse?customer=press`, time 2026-11-20 15:37 (UTC); check cards fill in, failures show text, a second visit is immediate.
- [ ] **Step 3:** Clone `converted/local_paper` → `products/demos/demo_local_paper`, title "Local Paper (demo)"; it opens in the Press view and renders. (In the scratch copy only; never in the wms-conf worktree.)
- [ ] **Step 4:** Save a screenshot to `~/Downloads/slayer_press_browse.png`.
