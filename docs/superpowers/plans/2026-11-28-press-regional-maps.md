# Press Regional Maps Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Regional maps for press products: a group of municipalities (any polygon table) drawn filled with its inner lines, simplified together on the server, picked and tuned in Slayer with one shared setting.

**Architecture:** The GIS engine gets a coverage mode (`MapOptions::coverage`, a linear tolerance in CRS units) that simplifies the polygons of a shape query together with GEOS `GEOSCoverageSimplifyVW`. WMS reads `"coverage": true` from a Map spec and converts the pixel `tolerance` to that linear tolerance with the page box it already uses. Slayer lists the areas of a source with `psql`, fits the weather map's area to its hand-placed towns, writes `layers/shapes/regions/<name>.json` and points the map's background, overlay and inside at it.

**Tech Stack:** C++17 (GEOS 3.13 C API in `/usr/geos313`, GDAL/OGR), SmartMet engine and plugin builds (Make), TypeScript (Fastify server, React UI, vitest), PostgreSQL via `psql`.

**Spec:** `docs/superpowers/specs/2026-11-28-press-regional-maps-design.md`

## Global Constraints

- Nothing is pushed (Slayer, wms, wms-conf, the engine). Nothing is installed into `/usr`.
- The engine work is on branch `press-coverage` in a new worktree `~/hub/brainstorm/engines/gis/.claude/worktrees/press-coverage` (from the current `config-schema` HEAD 1f69304); the WMS work on branch `press-coverage` in a new worktree `~/hub/brainstorm/plugins/wms/.claude/worktrees/press-coverage` (from dalipress HEAD 391a50db). Not in the shared dalipress worktrees: the new `MapOptions` field would break the Press agent's builds until the engine is installed.
- WMS builds against the engine worktree's headers: `make CXX="g++ -I$HOME/hub/brainstorm/engines/gis/.claude/worktrees/press-coverage/include-stage"` where `include-stage/engines/gis` is a symlink to the worktree's `gis/` (the first `-I` wins over the installed headers).
- No newspaper-proprietary symbols, maps or fonts in fixtures; test regions use `fminames.kunnat` (public municipality data).
- Database passwords only in `~/.pgpass`; Slayer never stores or logs one.
- Do not change the production product the user named. Test copies only in the scratch config `$S/edit`.
- Commit only after the task's tests and the typecheck pass (a failing run stops the commit).
- Every editor change updates the "?" help of its view.
- Ylä-Savo, the test region: `kuntano IN (140, 239, 263, 402, 595, 762, 925)` (Iisalmi, Keitele, Kiuruvesi, Lapinlahti, Pielavesi, Sonkajärvi, Vieremä).

## Review Focus

1. A region whose keys are not all in the table (merged municipalities, e.g. Juankoski 174 in Kuopio since 2017): the picker shows the missing ones and the server answers with the ones found — test in Task 4.
2. Fewer than two hand-placed towns, or all towns on one line: the area cannot be fitted; the map gets the region's extent with a note — test in Task 3.
3. No `psql`, no connection, a wrong password: the picker says why in one line; the rest of the editor works — test in Task 4.
4. Keys that are not numbers (or quoted text) reaching SQL: refused before any query — test in Task 4.
5. A tolerance so large that a municipality collapses: GEOS keeps it as a triangle (never drops it); the engine test checks the polygon count stays 7 — test in Task 1.

---

### Task 1: Engine coverage simplification

**Files:**
- Modify: `gis/MapOptions.h`, `gis/Engine.cpp` (`cache_keys`, `getShape`, a new `simplify_coverage`), `Makefile` (link `geos_c` from `/usr/geos313` if not yet)
- Test: `test/EngineTest.cpp`

**Interfaces:**
- Produces: `std::optional<double> MapOptions::coverage` — when set, the shape is simplified as a coverage with this linear tolerance in the CRS units of the result (after projection); the `simplifier` step is skipped; `minarea` and `mindistance` apply before it.

- [ ] **Step 1: Worktree.** `git -C ~/hub/brainstorm/engines/gis worktree add .claude/worktrees/press-coverage -b press-coverage`; `make` there. Expected: builds.
- [ ] **Step 2: Failing test `coverage()`** in `test/EngineTest.cpp`, registered with `TEST(coverage)`: options schema `fminames`, table `kunnat`, where the Ylä-Savo keys; `full = getShape(nullptr, options)`; `options.coverage = 0.02` (degrees); `simplified = getShape(nullptr, options)`. Assert: 7 polygons in both (`count_parts`); fewer points in `simplified` than in `full` (a helper `count_points` over `OGRGeometry::getPointCount`/rings); `GEOSCoverageIsValid` of `simplified` (converted with `OGRGeometry::exportToGEOS`) returns 1 with gap width 0; a second call returns the cached geometry (same pointer).
- [ ] **Step 3:** `make -C test test` — Expected: FAIL, `coverage` is not a member of `MapOptions`.
- [ ] **Step 4: Implement.** `coverage` in the cache key (`|cov=<value>` or `|cov=none`); in `getShape`, when `coverage` is set: the pipeline runs amalgamator (only if configured), `minarea`, `mindistance`, then `simplify_coverage(geom, *coverage)` instead of the simplifier. `simplify_coverage`: collection → GEOS (`exportToGEOS` with a `GEOSContextHandle_t`), `GEOSCoverageIsValid_r(ctx, g, 0, nullptr)`; if not 1, log one warning naming schema.table and where; `GEOSCoverageSimplifyVW_r(ctx, g, tol, 0)`; back with `OGRGeometryFactory::createFromGEOS`; keep the spatial reference.
- [ ] **Step 5:** `make && make -C test test` — Expected: all engine tests pass, `coverage` included.
- [ ] **Step 6: Commit** on `press-coverage`: `gis: coverage simplification of a shape (MapOptions::coverage, GEOS CoverageSimplifyVW)`.

### Task 2: WMS `coverage` in Map specs

**Files:**
- Modify: `wms/Map.h`, `wms/Map.cpp` (parse, hash), `wms/MapLayer.cpp` (the three `simplifier.bbox(box)` sites), `wms/IsobandLayer.cpp` and `wms/IsolineLayer.cpp` (`inside`/`outside` `getShape` calls), `docs/reference.md` (Map table), `docs/press-layers.md` (8.5: a regional map example)
- Test: `test/input/press_weathermap_region.get`, `test/dali/customers/test/products/press_weathermap_region.json`, `test/dali/customers/test/layers/shapes/regions/yla-savo.json`, expected output `test/output/press_weathermap_region.get`

**Interfaces:**
- Consumes: `MapOptions::coverage` (Task 1).
- Produces: Map key `"coverage": true|false`. With it, `Map::coverageLinear(const Fmi::Box& box)` sets `options.coverage = tolerance_px × pixel size` (the pixel size as `GeometrySimplifier::bbox` computes it) and leaves the simplifier inactive.

- [ ] **Step 1: Worktree** `git -C ~/hub/brainstorm/plugins/wms worktree add .claude/worktrees/press-coverage -b press-coverage dalipress`; the include stage of Global Constraints; build with the `CXX=` override. Expected: builds.
- [ ] **Step 2: Failing test product** `press_weathermap_region`: a weathermap of 200 × 240 with `area` `{"projection": {"crs": "EPSG:3067", "x1": 400000, "y1": 6960000, "x2": 560000, "y2": 7090000}}`, `background` `{"map": "json:shapes/regions/yla-savo.json", "attributes": {"fill": "#f3e6c8"}}`, `overlay` `[{"map": "json:shapes/regions/yla-savo.json", "attributes": {"fill": "none", "stroke": "#ffffff", "stroke-width": "0.6"}}]`, `inside` the same file; the region file `{"schema": "fminames", "table": "kunnat", "where": "kuntano IN (140, 239, 263, 402, 595, 762, 925)", "tolerance": 6, "coverage": true}`.
- [ ] **Step 3:** run the product through the scratch smartmetd (engine and WMS from the worktrees by `libfile`). Expected: error `Map does not have a setting named 'coverage'`.
- [ ] **Step 4: Implement** parsing (`coverage` as bool, else throws), the hash, and the conversion at every `getShape` of a Map (MapLayer's three sites; Isoband and Isoline `inside`/`outside`, using the layer's box) so that fill, lines and mask share one simplified geometry (same options, same cache entry).
- [ ] **Step 5:** render; check with `test/checks/svg_flat.py` that the background's path and the overlay's path have identical coordinates and that the path has fewer points than with `"coverage": false`; save the expected output. Document the key (reference.md) and the regional map (press-layers.md 8.5).
- [ ] **Step 6: Commit** on the WMS `press-coverage` branch: `press: Map "coverage": simplify a region's polygons together (regional maps)`.

### Task 3: Fitting a map's area to its towns (core)

**Files:**
- Create: `packages/core/src/press/regions.ts`; export from `packages/core/src/index.ts`
- Test: `packages/core/test/press-regions.test.ts`

**Interfaces:**
- Produces:
  - `fitArea(towns: { e: number; n: number; x: number; y: number }[], width: number, height: number): { x1: number; y1: number; x2: number; y2: number; residual: number } | { problem: string }` — e, n projected; x, y page (y down). Two least-squares lines `x = a·e + b`, `y = c·n + d`; `x1 = −b/a`, `x2 = (width − b)/a`, `y2 = −d/c`, `y1 = (height − d)/c`; `residual` the largest distance of a town from its fitted place (page units).
  - `extentArea(ext: { x1: number; y1: number; x2: number; y2: number }, width: number, height: number, margin = 0.05): { x1; y1; x2; y2 }` — the extent widened by the margin and to the block's aspect.
  - `regionWhere(keyColumn: string, keys: (number | string)[]): string | { problem: string }` — `kuntano IN (140, 239)`; strings quoted with `'` doubled; refuses a key column that is not an SQL identifier, an empty list, non-finite numbers.

- [ ] **Step 1: Failing tests:** three towns from a known transform (`x = 0.001·e − 400`, `y = −0.001·n + 7090`) fit exactly (residual < 1e-6, `x1 = 400000`, `y2 = 7090000`); one town or all on one line → `{ problem: "The towns do not span an area: at least two towns apart in both directions are needed" }`; `extentArea` of 100 × 50 in a 200 × 200 block → square, centred, 5 % wider; `regionWhere("kuntano", [140, 239])` → `kuntano IN (140, 239)`; `regionWhere("adm1_code", ["SOM-1", "O'X"])` → `adm1_code IN ('SOM-1', 'O''X')`; `regionWhere("x; drop", [1])` → problem.
- [ ] **Step 2:** `npx vitest run test/press-regions.test.ts` — Expected: FAIL, missing exports.
- [ ] **Step 3: Implement** the three functions.
- [ ] **Step 4:** the test passes; `test/entry.test.ts` lists the new exports.
- [ ] **Step 5: Commit** `press: fitting a map's area to its hand-placed towns; region where clauses`.

### Task 4: Region sources and areas from PostGIS (server)

**Files:**
- Create: `packages/server/src/regions.ts`
- Modify: `packages/server/src/userconfig.ts` (`regions.sources`, `gis` connection), `packages/server/src/cli.ts` (`--gis <host:port/db>`), `packages/server/src/app.ts` (register), `packages/server/src/dto.ts`
- Test: `packages/server/test/regions.test.ts` (a fake `psql` script on PATH answering fixed rows; `run.ts` stays the only process starter)

**Interfaces:**
- Consumes: `regionWhere`, `fitArea`, `extentArea` (Task 3).
- Produces:
  - `RegionSource { id; title; pgname?; connection?: string; crs: string; schema; table; key; name; group }`, built-in `fi-kunnat` = `{ title: "Finnish municipalities", crs: "EPSG:3067", schema: "fminames", table: "kunnat", key: "kuntano", name: "kuntanimi", group: "maaknimi" }`.
  - `GET /api/press/region-sources` → `{ configured: boolean; sources: RegionSource[] }` (configured: a connection is known).
  - `GET /api/press/regions?source=` → `{ areas: { key: number | string; name: string; group: string }[] }` (`psql -At -F '\t' -h -p -d -U -c "SELECT key, name, group FROM schema.table ORDER BY 3, 2"`).
  - `POST /api/press/region-area` body `{ source, keys, width, height, towns?: { longitude, latitude, x, y }[] }` → `{ projection: { crs, x1, y1, x2, y2 }, residual?: number, missing: (number|string)[], note?: string }`: towns projected with `ST_Transform` in one query; with ≥ 2 usable towns `fitArea`, else `extentArea` of `ST_Extent(ST_Transform(geom))` with the note `Fitted to the region: the map has no hand-placed towns`.
  - Errors in one line: `psql is not installed`, `No GIS database: start Slayer with --gis host:port/db`, `The GIS database refused the connection: <first line of stderr>`.

- [ ] **Step 1: Failing tests:** sources with and without a connection; areas parsed from the fake psql's tab-separated rows; a key that is not a number refused with 400 before psql runs (the fake psql records its calls: none); missing keys reported (`missing: [174]`); `psql` absent → the one-line message; region-area with three towns calls the fit, with none the extent and the note.
- [ ] **Step 2:** run; Expected: FAIL (no module).
- [ ] **Step 3: Implement**; identifiers checked against `/^[A-Za-z_][A-Za-z0-9_]*$/`; `PGPASSFILE` passed through the environment untouched, never a password.
- [ ] **Step 4:** server tests, `readonly.test.ts` included, pass; typecheck clean.
- [ ] **Step 5: Commit** `press: region sources and areas from PostGIS (psql), area fitted to the towns`.

### Task 5: The region picker (UI)

**Files:**
- Create: `packages/ui/src/components/PressRegion.tsx`
- Modify: `packages/ui/src/components/PressBlocks.tsx` (`WeathermapForm`: *Region…*, Advanced and Simple), `packages/ui/src/help/topics.ts` (`press-block` and `press-canvas-simple` rows), `packages/ui/src/styles.css`
- Test: `packages/ui/test/press-region.test.tsx`

**Interfaces:**
- Consumes: the Task 4 endpoints; `saveBatch` (create file + JSON edits in one save); the probe renders (`/api/preview/map` with `subst`).
- Produces: `RegionPicker({ customer, mapPath, map, onDone })`.

- [ ] **Step 1: Failing tests:** the areas grouped (a group box ticks all its areas; a search filters); an existing region file (`background.map` = `json:shapes/regions/<name>.json`) opens with its areas ticked; *Save* creates `dali/customers/<c>/layers/shapes/regions/<name>.json` = `{schema, table, where, tolerance, minarea?, coverage: true}` and sets the map's `area` (from region-area), `background` `{map, attributes: {fill}}`, `overlay` (one entry, appended or replaced if it names a region), `inside` — one save; the tolerance starts from the customer's most common region tolerance, else `DEFAULT_REGION_TOLERANCE`; *Apply to all regional maps* edits `tolerance` and `minarea` of every region file of the customer in one save; the fit's residual and note are shown; a missing key is listed (`Not in the table: 174`); the unconfigured message.
- [ ] **Step 2:** run; Expected: FAIL.
- [ ] **Step 3: Implement.** Fill and line attributes: those of the customer's first existing regional map, else fill `#f3e6c8`, lines `#ffffff` 0.6. Preview: while open, the canvas renders with `subst` `{"<map qid>.background": {map: {...inline region...}, attributes}, "<map qid>.overlay": [...], "<map qid>.inside": {...}, "<map qid>.area": {...}}` (inline, no file refs), re-rendered 500 ms after the last change.
- [ ] **Step 4:** UI tests pass; typecheck clean; help rows added.
- [ ] **Step 5: Commit** `press: region picker for weather maps (areas by group, shared simplification, preview)`.

### Task 6: The default tolerance, and the live check

**Files:**
- Modify: `packages/ui/src/components/PressRegion.tsx` (`DEFAULT_REGION_TOLERANCE`), the spec (the value found)

- [ ] **Step 1:** scratch smartmetd with the engine and WMS of Tasks 1–2 (`libfile` in `$S/cnf2/reactor.conf`); Slayer with `--gis smartmet-test:5444/gis --references <references>`.
- [ ] **Step 2:** on test copies (`zz_*`) of three converted products with local maps (local_paper; two more found by `grep -l '"towns"'` among converted products whose reference PDFs show a region), pick the region in the picker; with the reference overlay (Difference) try tolerances 2, 4, 6, 8, 12 px; choose the one closest to the printed pages for all three.
- [ ] **Step 3:** set `DEFAULT_REGION_TOLERANCE`, record it in the spec, commit `press: default region simplification from the published pages`.
- [ ] **Step 4:** Chrome check the user follows: the picker on local_paper's copy, a tolerance change previewed, Save, the region drawn under the towns.
