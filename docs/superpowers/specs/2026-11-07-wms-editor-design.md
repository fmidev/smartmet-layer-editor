# Slayer (SmartMet Layer Editor) — WMS/WMTS/OGC Tiles Configuration — Design

Date: 2026-11-07
Status: draft, awaiting review
Supersedes: the 2026-04 sketch in `sketch-2026-04/` (retained for reference only)

## 1. Purpose and users

A local, browser-based editor for the SmartMet Server WMS/Dali configuration repository
`wms-conf` (~6,000 JSON/CSS/SVG files under `wms/`, `dali/`, `csection/`, deployed to
production by Jenkins rsync on merge to `main`).

**Users** are meteorologists who design colour scales and visualizations for common tasks,
with developers stepping in for genuinely new ideas. They know the `wms-conf` directory
structure and basic JSON. The editor therefore **does not hide files or JSON**; it makes
common work faster and safe, and makes the structure easier to understand.

**Success means:**

- Saving never alters anything that was not edited (byte-for-byte), and never breaks a
  file the server could read before.
- What the editor shows as "resolved" is exactly what the SmartMet server resolves.
- A meteorologist can go from "open product" to "edited colour scale, previewed, linted,
  committed on a feature branch, PR opened" without leaving the editor or using a git
  client.
- The editor actively helps shorten the configuration by suggesting variants and
  includes, but never rewrites the configuration on its own.

### 1.1 Why a redesign

An assessment of the 2026-04 sketch against a copy of the real checkout found:

- Load + save with **no edits** changed the CSS of 114 of 143 isoband files (273 rules
  dropped, comments lost, 53 named colours such as `white` turned into black) and dropped
  content from 14 isoband/isoline JSON files.
- Its include resolver omitted Spine's `resources/layers` and `resources` fallbacks: it
  reported 775 wms and 7 dali products as having broken includes, all false positives.
- It listed 20 of 1,629 wms products (no recursion into subdirectories) and could not edit
  nested layers or styles.
- No authentication, wildcard CORS, a backup-restore endpoint that could copy any file
  into the tree, a prefix-only path check, and an open proxy.

None of its code is carried over. Its feature list is input to this design.

## 2. Decisions

| Topic | Decision |
|---|---|
| Deployment | Local only. Each user runs the editor against their own `wms-conf` git checkout. |
| Git | Editor provides git helpers (branch, diff, lint, commit, push, open PR). Merging stays on GitHub. |
| Preview | By default a smartmetd that the editor starts and manages on the same checkout (roots `<conf>/wms` and `<conf>/dali`); an external smartmetd by URL is optional. |
| Stack | TypeScript throughout: `core` library, Node (Fastify) server, React + Vite UI. |
| JSON on disk | Untouched text is preserved byte-for-byte. Edited or new values are written in the repository's conventional style (2-space indent, one setting per line). The editor never reformats a file on its own. |
| JSON on screen | Shown in a compact *display* format (§4.4). Display only — never written to disk. |
| Name | `smartmet-layer-editor` for the repository, packages and command; "Slayer" (SmartMet layer editor) as the display name in the UI. Renamed from wms-editor to Tessera on 2026-11-07 and to this on 2026-11-09: "layer" is common to WMS, WMTS and OGC Tiles, and the prefix follows the fmidev `smartmet-*` repositories. |
| v1 scope | Phases 1–6 (§10), all done: colour scale editing, product/layer editing, WMS styles, variants, live preview, git + linters, suggestions and refactoring. |
| Future | A VS Code extension reusing `core` is to be evaluated once v1 works. `core` must not depend on the server or UI. |

## 3. Architecture

One repository (`~/smartmet-layer-editor`, https://github.com/fmidev/smartmet-layer-editor), three packages (npm workspaces):

```
packages/
  core/     pure TypeScript; all knowledge of the configuration; no HTTP, no UI
  server/   Fastify on 127.0.0.1; I/O, git, linters, preview proxy, file watching
  ui/       React + Vite; displays data, produces edit operations
```

### 3.1 Data flow

1. UI requests a product → server reads files → `core` resolves it, recording the source
   (file, JSON path, text offset) of every resolved value.
2. User edits a value → UI sends an **edit operation** addressed to the *source* file:
   `{file, baseHash, edits: [{jsonPath, newValue}] }` (or CSS equivalents).
3. Server re-reads the file, checks `baseHash` (§7.3), asks `core` to turn the operations
   into minimal text edits, writes the result.
4. File watcher notifies the UI; preview re-renders (§6).

The UI never sends whole files.

### 3.2 `core` modules

| Module | Responsibility |
|---|---|
| `tree` | Discover roots (`wms`, `dali`, `csection`), customers, products (recursively), layer files, resources. |
| `resolve` | Exact port of Spine `JSON::preprocess`, `dereference`, `replaceReferences`, `expand` (`spine/spine/Json.cpp`) and the plugin's `Plugin::resolveFilePath` (CSS/SVG lookup, `plugins/wms/wms/Plugin.cpp`). Every resolved node carries its source location. |
| `variants` | Port of `ogc/LayerFactory.cpp` variant expansion and `JsonTools::apply_variant_references` / `apply_variant`. |
| `jsondoc` | JSON-with-comments document built on `jsonc-parser`: parse with positions, apply `(jsonPath, value)` edits as minimal text edits, preserve comments and untouched bytes. |
| `cssdoc` | CSS document built on `postcss`: rule lookup by class, minimal declaration edits, preserve comments/whitespace/order/unknown rules. |
| `format` | Compact display formatter (§4.4) and the repository-style writer for new/edited values. |
| `colour` | Full CSS Color parsing/serialisation: hex (3/4/6/8), `rgb[a]()`, `hsl[a]()`, all named colours, `none`, `transparent`, `url(#…)`, `currentColor`. Unparseable values are opaque and preserved as written. |
| `scale` | Colour scale model (isobands, isolines, generator-form isolines), operations, checks. |
| `styles` | WMS style model: override layers matched to base layers by `qid`. |
| `schema` | Layer-type and structure schemas generated from the plugin's `docs/reference.md` (§4.3). |
| `validate` | Instant checks (§7.1). |
| `index` | Checkout-wide index: content hashes of files and blocks, include graph ("who uses this file"). Basis for usage warnings and suggestions (§8). |

### 3.3 Resolution rules (normative)

These must match the server exactly; the server source is authoritative where this text
is ambiguous.

- `json:<name>`, `<name>` relative: try `<customer>/layers/<name>`; if missing, treat as
  `/<name>`. `json:/<name>`: try `<root><name>`, then `<root>/resources/layers<name>`,
  then `<root>/resources<name>` (`resolve_json_include`, `Json.cpp`).
- Included content is itself preprocessed with the same root and layers path. The server
  has no cycle protection; the editor detects cycles and reports them as errors.
- `ref:<path>` resolves against the whole document after include expansion; paths use
  jsoncpp `Json::Path` syntax including `[n]` indices. A dereferenced value is **not**
  dereferenced again. A null target is an error.
- CSS/SVG/filter files follow `Plugin::resolveFilePath`, including the
  `resources/filters` special case.
- Processing stages match the plugin (`type=cnf&stage=1..4`) so that each stage can be
  compared with the server (§6.4).
- JSON parsing must accept what jsoncpp accepts in the checkout (comments; the 3 files
  that standard JSON parsers reject today must load).

## 4. Editing

### 4.1 Layout

- **Left**: tree of roots/customers/products/layer files; search over customers, product
  paths, parameters, producers, qids, file names.
- **Centre**: editor for the selected item.
- **Right**: preview (§6).

Every displayed value links to the file and line it comes from.

### 4.2 Product view

- Views and the **nested** layer tree. Each node shows `layer_type` (or `tag`), `qid`,
  `parameter`, and a marker when it comes from an include or `ref:`.
- **Raw / resolved toggle**: "as written" (editable) vs "as the server sees it"
  (read-only; each value linked to its source file).
- **Layer JSON editor** (CodeMirror 6) in compact display format, with schema-based
  completion, type checks and per-setting documentation tooltips. `json:` values
  complete from the real lookup order and show which file the server would pick.
- **Structural actions**: add, duplicate, delete, move layers within/between groups and
  views; add a `qid` to a layer. All are minimal edits to the product file.

### 4.3 Schema

A build-time script parses the layer-type and structure tables in the plugin's
`docs/reference.md` into JSON schemas committed in `core`. A test fails when the
committed schema is out of date with respect to a given plugin checkout (path
configurable), so drift is visible. Unknown settings are warnings, not errors.

### 4.4 Compact display format

- An object or array is shown on **one line** if it contains no multi-line child and the
  line fits within the display width (default 100 columns, configurable).
- Otherwise it is shown with **one member per line**.
- No other mixed layouts. Comments are shown in place.
- Display only: edits made in this view are translated into edit operations; the file
  keeps its own formatting (§2).

### 4.5 Colour scale editor

Opens for isoband/isoline files and for isobands/isolines written inline in a product.

- Band table: `lolimit`, `hilimit` (or `value`), `qid`, class, colour swatch, alpha,
  stroke/stroke-width for isolines. A to-scale vertical colour bar alongside.
- Colours are edited where they actually live: a CSS rule, an inline `attributes.fill`/
  `stroke`, or a shared CSS file. Editing a CSS file used by other products first shows
  who else uses it (from `index`).
- Operations: split, merge, insert band; shift limits; regenerate qids/classes from a
  pattern following the plugin's `autoqid`/`autoclass` rules (`.` → `,`, `inf`/`-inf`/
  `nan` for missing limits); apply a palette (interpolation between chosen colours in
  OKLCH); copy a palette from another scale.
- Live checks: gaps, overlaps, classes missing from CSS, CSS rules no band uses (warning
  only; never deleted), duplicate qids.
- Generator-form isolines (`startvalue`/`endvalue`/`interval` etc.) are edited as those
  values, not expanded into a list.

### 4.6 Styles view

For WMS products: the product's `styles`, each style's override layers shown next to the
base layers they replace (matched by `qid`), unmatched qids flagged, preview per style.

### 4.7 Variants

- The product view shows `variants` as a table: one row per variant, one column per
  overridden setting (`name`, `title`, `abstract`, `producer`, `<qid>.<path>` …).
- Selecting a variant shows its effective JSON with overridden values highlighted and
  previews it under its own layer name.
- Editing a value while a variant is selected asks: **all variants** (edit the base) or
  **this variant only** (write `<qid>.<path>` into the variant). If the target layer has
  no `qid`, offer to add one.
- Validation is mandatory because the server skips a failing variant **silently**
  (`LayerFactory.cpp`): every variant must have `name` and `title`, every key must
  address an existing setting in the right phase, and the effective product must pass
  the normal checks.
- A file with `variants` publishes only its variants; the UI states this.

### 4.8 Shared includes

Before editing a file that other products include, show "used by N products" (list
available) and offer: **edit the shared file**, or **make a private copy for this
product** (copy the file, repoint this product's `json:`).

## 5. Saving

- Edits are applied as minimal text edits by `jsondoc`/`cssdoc`. If an edit cannot be
  expressed as a minimal change, the save is **refused** with an explanation; there is no
  fallback to rewriting the file.
- New or replaced values are formatted in repository style (2-space indent, one setting
  per line, no trailing commas) so that the repository's eslint/stylelint pass.
- Undo/redo per session, built on the edit operations. Long-term history is git; no
  separate backup directory.

## 6. Preview

### 6.1 Connection

By default the editor starts a local smartmetd on the same checkout (wms and dali roots
`<conf>/wms` and `<conf>/dali`, generated configuration, engines from `--smartmet-engines`
or the installed defaults) and restarts it on request. `--smartmet <url>` uses an external
smartmetd instead (health-checked, roots not verified); `--no-smartmet` turns the preview
off. The status bar shows the state (starting, ready, exited, unreachable). All requests go
through the server's proxy, which forwards only to that smartmetd.

### 6.2 Requests

- dali: `/dali?customer=…&product=<path>&time=…&type=png` plus optional overrides
  (projection, size).
- wms: `GetMap` with the layer name derived from the file path (`customer:path:to:product`)
  or the variant name, plus `STYLES`, `TIME`, `ELEVATION`.
- Legend shown next to the map when the product has a legend layer or `legend_url_layer`.
- Time/level choices from GetCapabilities (wms) or producer metadata (dali). A new
  product may not appear in GetCapabilities until the server's next rescan; the controls
  then fall back to manual entry and say why.
- Server errors are displayed as the server's exception text.

### 6.3 Refresh

Saves trigger a debounced re-render. The server's JSON cache invalidates on file
modification time with one-second resolution, so if a file is saved again within the same
second the editor advances its mtime to guarantee the server notices.

### 6.4 Comparison with the server

"As the server sees it" fetches `type=cnf&stage=<n>` from smartmetd and shows a diff
against `core`'s resolution of the same stage. The same comparison is an optional test
over the whole checkout (§9).

### 6.5 Before/after

The preview keeps the image from before the current edit session for toggle/swipe
comparison.

## 7. Validation, git, safety

### 7.1 Validation

1. **Instant** (`core`, as you type): JSON syntax; schema; broken `json:`/`ref:`/CSS/SVG
   references using §3.3; scale gaps/overlaps/duplicate qids; style overrides matching no
   base layer; variant checks (§4.7); include cycles.
2. **Repository linters**: the checkout's own `npx stylelint`, `npx eslint`,
   `validate-xml.sh`, `validate-svg.sh`, run on changed files only, results linked to
   lines. Commit is blocked on errors unless the user explicitly overrides.
3. **Server render check** (optional): render each changed product (and each variant)
   once via smartmetd and report failures.

The Jenkins deployment does not run linters, so these checks are the only automatic gate
before production.

### 7.2 Git

- Panel: current branch, changed files, side-by-side diff.
- **Start a change**: enter a ticket (e.g. `PAK-10123`) → fetch, create
  `feature/PAK-10123` from up-to-date `origin/main`. Editing on `main` shows a warning
  banner.
- **Commit**: choose files, message pre-filled `[PAK-10123] `.
- **Push**, then open GitHub's new-PR page, or create the PR with `gh` if installed.
- Never: force-push, reset, rebase. Discarding a file's changes requires confirmation.
- Implemented by invoking the `git` executable.

### 7.3 Conflicts

Every write carries the SHA-256 of the file content the edit was based on. If the file
has changed on disk, the write is refused (HTTP 409) and the UI offers reload or a diff
between the user's edit and the current file. Files changed externally while open are
flagged immediately via the watcher.

### 7.4 Server security

- Listens on 127.0.0.1 only.
- Random per-session token, passed in the URL the server prints at startup, required on
  every API call; same-origin only, no CORS.
- Every path is resolved with `realpath` and must lie inside the checkout (component-wise
  check, not string prefix); symlinks pointing outside are rejected.
- No endpoint takes an arbitrary filesystem path from outside the checkout.
- The preview proxy forwards only to the configured smartmetd URL.
- Limitation: smartmetd has no bind option (it listens on tcp::v4(), all interfaces), so a
  managed smartmetd is reachable from the network on its port although the editor itself is
  not. Use a host firewall, `--no-smartmet` or `--smartmet <url>` if that matters.
- Batch operations show the complete diff before writing.

## 8. Variants and includes: shortening the configuration

### 8.1 Current state (measured 2026-11-07)

- Variants are used by 32 of 1,626 wms products (342 variants in total).
- 801 wms products form 158 groups with identical structure differing in at most 6
  values (largest group: 122). The differing values are almost always `title`,
  `abstract`, `producer`, `parameter`, the `isobands` include and `css`, which is exactly
  what variants exist for.
- 359 include JSON files are exact copies of another (157 groups); 306 CSS files are
  exact copies (138 groups).
- 915 inline blocks are repeated verbatim in 3 or more product files (one 290 times);
  only 7 of them already exist as include files.

### 8.2 Suggestions (phase 6)

Suggestions are computed from `index` and are **never applied automatically**.

- **While editing**: "this block is identical to `<include>` (used by N products) — use
  `json:` instead"; "this product differs from `<product>` only in `producer`,
  `parameter` — add it as a variant there instead"; on creating a new product, offer
  "add as a variant of an existing product".
  *Amendment:* the new-product suggestion is out of scope (Slayer has no new-product action); "variant of"
  suggestions are shown for existing products. The report's figures are per root and per customer (variants
  and includes are never merged across customers or roots), so they are lower than the totals above.
- **Duplication report**: groups ranked by how much they would shorten the
  configuration, intended to be worked through ticket by ticket.

### 8.3 Refactoring actions

- **Merge into variants** (wms only; dali and csection have no variants): create one file with `variants` (one per original product,
  `name` = the original's path-derived layer name, `title`/`abstract` and differing
  settings as `<qid>.<path>` keys, adding `qid`s where needed); delete the originals.
  *Amendment (variant keys):* a difference at an array path maps to the nearest ancestor object that has (or
  can be given) a qid; if the path still passes through an array, the whole first array-valued member below
  that object is overridden (the server replaces it). Top-level arrays of scalars (e.g. `keyword`) are
  overridden whole by a top-level variant key.
- **Use existing include**: replace an inline block by `json:` to an identical file.
- **Extract include**: move a repeated block to a new file and reference it from all
  occurrences.
- **Consolidate duplicate files**: keep one copy (preferring `resources/` when shared
  across customers) and update every `json:` reference; delete the rest.

### 8.4 Equivalence proof

Before writing, a refactoring must show that nothing observable changes:

- For every affected wms layer (including each variant) and dali product, the fully
  expanded result from `core` before and after must be identical, including layer names,
  titles and abstracts.
- If smartmetd is connected: GetCapabilities layer names/titles/abstracts and the
  server's stage-4 output for each affected layer must be identical before and after.
- The full diff is shown; each refactoring is committed separately.

## 9. Testing

- **Unit tests** (`core`, Vitest): resolver against fixture trees with one case per rule
  in §3.3; variants; colour parsing/serialisation; formatters; scale operations;
  validation; index.
- **Whole-checkout test** (`core`, against a configurable path to a `wms-conf` copy;
  skipped with a clear message if absent):
  - (a) load + save with no edits changes zero bytes, for every JSON and CSS file;
  - (b) a scripted set of edits (change a colour, split a band, add a layer, rename a
    qid, add a variant override) changes exactly the expected bytes, and the result passes
    the repository's eslint and stylelint;
  - (c) the resolver reports no broken includes where Spine resolution finds none;
  - (d) refactoring actions applied to sample groups pass the equivalence proof.
- **Server comparison** (optional, needs smartmetd): for every product and variant,
  `core`'s stage-4 output equals the server's `type=cnf&stage=4`.
- **Server tests**: path confinement (including sibling-prefix and symlink escapes),
  token and origin checks, proxy restriction, conflict handling, git helpers against a
  temporary repository.
- **UI**: component tests for the scale editor, layer tree and variants table; a few
  Playwright end-to-end runs (open product → edit colour → see diff → commit).

## 10. Delivery phases

Each phase ends with something usable.

1. **Foundation** (done): `core` — tree, resolver, variants, `jsondoc`/`cssdoc`, formatters,
   colour, validation, index; whole-checkout tests (a)–(c) passing on the real checkout.
   Nothing else starts until these pass.
2. **Read-only browser** (done): server (security per §7.4), tree, search, product view with
   raw/resolved display, source links, instant checks.
3. **Editing** (done): layer JSON editor, structural actions, colour scale editor, styles view,
   variants table, shared-include handling, conflicts, undo.
4. **Preview** (done): smartmetd connection, map and legend, time/level controls, server
   comparison, before/after.
5. **Git and linters** (done): branch, diff, lint, commit, push, PR.
6. **Suggestions and refactoring** (done): inline suggestions, duplication report, refactoring
   actions with equivalence proof.

**Packaging**: `smartmet-layer-editor --conf ~/wms-conf [--smartmet <url> | --no-smartmet] [--smartmet-engines <dir>] [--smartmetd <path>]` (after `npm link` in the repo; `npm start -- --conf …` also works).
Requires Node (already required by `wms-conf` for its linters).

## 11. Out of scope for v1

- Shared-server / multi-user mode.
- VS Code extension (to be evaluated after v1, reusing `core`).
- Dedicated editors for new layer types beyond the schema-driven JSON editor.
- Editing SVG symbols, markers and patterns.
- Automatic (unrequested) refactoring of the configuration.
