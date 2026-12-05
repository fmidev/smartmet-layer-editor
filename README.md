# Slayer

Slayer (SmartMet Layer Editor, `smartmet-layer-editor`) is a local editor for SmartMet Server WMS and Dali
configuration (a checkout such as `~/wms-conf`). It resolves products the way the server does (includes,
references, substitutions, WMS layer variants), shows where every value comes from, and edits the files
with minimal, formatting-preserving changes.

![A product in Slayer: the tree, the resolved product with its outline, and the map rendered by the
SmartMet Server](docs/screenshots/product.png)

More pictures are under [Screenshots](#screenshots), and the [user guide](docs/user-guide.md) walks through the
everyday tasks (finding, reading and editing a product, the map preview, the Display mode, Capabilities) with
pictures.

Features:

- **Editing**: product and layer JSON and CSS are changed in place; only the bytes that must change change.
- **Colour scales**: edit isoband and isoline scales (colours, splitting and merging bands, palettes) with the CSS they use.
- **Styles and variants**: edit styles and WMS layer variant overrides.
- **Layer actions with dependents**: add, duplicate, delete and move layers and add a qid. Before a change the
  dependents are shown (masks and other `#id` users, `ref:` paths, styles, variants), and an edit that would
  make a `ref:` point at a different value is refused.
- **Shared files**: before the first edit of a file that other products use too, the products are listed;
  from a product you can instead make a private copy of the file for that product.
- **Conflicts and undo**: every write checks the file has not changed meanwhile (a conflict shows the current text); every edit can be undone and redone.
- **Preview**: maps and legends rendered by your SmartMet Server from the checkout you edit, with a comparison to what the server sees.

## Requirements

Node.js 22. For the preview, a running SmartMet Server whose WMS and Dali roots are the checkout you edit;
or, to let Slayer start one, the SmartMet Server RPMs `smartmet-server`, `smartmet-plugin-wms` and the engines
`smartmet-engine-querydata`, `-contour`, `-gis`, `-geonames` and `-avi`.

## Install and run

```sh
npm ci && npm run build
npm start -- --conf ~/wms-conf --smartmet http://127.0.0.1:8080
```

or, to have a `smartmet-layer-editor` command (and its short name `slayer`):

```sh
npm link
smartmet-layer-editor --conf ~/wms-conf --smartmet http://127.0.0.1:8080
```

or as an RPM (noarch; it needs the system Node.js 22, on EL8/EL9 `dnf module enable nodejs:22`):

```sh
make rpm    # ~/redhat/RPMS/noarch/smartmet-layer-editor-*.noarch.rpm
```

The RPM installs `/usr/bin/smartmet-layer-editor` (also as `slayer`) and, in `/usr/share/smartmet-layer-editor`, the server
bundled into one file with the UI beside it; no `node_modules`. `make rpm` puts an npm cache in the
source tarball, so the build itself needs no network. `make test` runs the typecheck and the unit tests, and when the RPM is installed also
`packaging/test-installed.sh` (both commands start, serve the UI and answer the API); CircleCI builds, installs
and tests the RPM on RHEL 8, 9 and 10 (`.circleci/config.yml`).

`--smartmet` names the SmartMet Server you already run on that checkout. To not type it every time,
save it once (see Preview) and start with just `smartmet-layer-editor --conf ~/wms-conf`.

Open the URL it prints (`http://127.0.0.1:8765/?token=…`; another port if 8765 is taken). The server listens on 127.0.0.1 only and
the token is new each time it starts: after a restart open the new URL; tabs still open from
the previous run get 401 errors.

Options:

- `--port <n>`: the port. Without it Slayer uses 8765, or a free port when 8765 is taken (for example by
  another user on the same host). A port given with `--port` is used as is: if it is taken, Slayer exits.
  `0` picks a free one.
- `--no-watch`: do not watch the checkout for changes. By default edits made elsewhere (your
  editor, `git checkout`) show up in the open views and the index is rebuilt. Without the watcher a
  refactoring preview or apply analyses the checkout again first (a few seconds), so its proof never
  relies on an analysis made before a change Slayer could not see.
- `--smartmet <url>`, `--no-smartmet`, `--managed-smartmet`, `--smartmet-engines <dir>`, `--smartmetd <path>`:
  see Preview.

## Preview

The preview shows the maps and legends of a SmartMet Server next to the product. Usually that is the server
you already run with your own data, on the port you chose, with its WMS and Dali roots in the checkout you
edit. Slayer never starts or stops it. Its state is in the status bar.

Which server, in this order:

1. The command line: `--smartmet <url>` (your server), `--managed-smartmet` (Slayer starts one, below) or
   `--no-smartmet` (no preview).
2. The environment variable `SLAYER_SMARTMET`.
3. The file `~/.config/smartmet-layer-editor/config.json` (under `$XDG_CONFIG_HOME` when it is set; the
   variable `SLAYER_CONFIG` can name another file):

   ```json
   { "smartmet": "http://127.0.0.1:8080" }
   ```

`SLAYER_SMARTMET` and the file take a URL, `managed` or `off`. With none of these there is no preview, and
the status says how to give the server. A user name or password in the URL is refused.

**Does the server read this checkout?** Your edits show in the preview only if the server reads the files
Slayer edits. When the server is reachable Slayer checks this: it writes a hidden product that needs no data
(a graticule), `wms/customers/<customer>/products/slayer-probe-<random>.json`, asks the server's
GetCapabilities (with `show_hidden=1`) until the layer appears, and removes the file. That takes as long as
the server needs to notice a new layer (its `wms.get_capabilities.update_interval`, usually seconds), at most
2 minutes; it runs again when the server comes back after being unreachable. If the layer does not appear,
the status bar shows "external (reads other files?)": the server probably reads another directory. The probe
is never shown in Slayer's views or git status, and one left behind by a killed Slayer is removed at the
next check. The customer used is the first (alphabetically) whose layers the server accepts: one with the
legend templates `symbol`, `isoband` and `isoline` (in `wms/legends/templates` or its own).

### A server started by Slayer

`--managed-smartmet` (or `managed` in `SLAYER_SMARTMET` or the file) starts a `smartmetd` on the checkout
(its WMS root is `<conf>/wms`, its Dali root `<conf>/dali`) for machines where you do not run one. It
can be restarted from the status bar.

- `--smartmet-engines <dir>`: a directory with your engine configuration files for it (implies
  `--managed-smartmet`).
- `--smartmetd <path>`: the `smartmetd` executable to run (default: the installed one; implies
  `--managed-smartmet`).

Most real products need real data. The engine configurations Slayer generates by default use the FMI test
database (`smartmet-test:5444`) and the test data in `/usr/share/smartmet/test/data`, so only products
that the test data can render work (for example `fmi:ecmwf:europe:precipitation` at 2008-08-05T12:00:00Z).
To preview products that use your own data, give engine configurations that point at it with
`--smartmet-engines`.

Edits reach the preview without a restart: a product's WMS JSON immediately, CSS and Dali files within about
10 to 12 seconds, and new WMS layers appear in GetCapabilities after about 35 seconds. A WMS layer that is
still not in GetCapabilities after that was not published by the server, usually because its producer has
no data there (with the default engine configurations: anything outside the test data); the preview says
so, and the map answers "The requested layer is not supported".

Security: the managed `smartmetd` has no bind option and listens on all interfaces (it binds `tcp::v4()`),
unlike Slayer itself. Use a host firewall, `--no-smartmet` or `--smartmet <url>` if that is a concern. A Slayer
that is killed with SIGKILL can leave its `smartmetd` running: find it by the PID shown in the status and
kill that.

## Status

All phases (1 to 6) are done: the read-only browser, editing with colour scales, styles, variants and layer
actions, conflicts and undo, the preview, git and linters, and suggestions and refactoring.

## What it shows and does

- **Tree**: roots, customers, products (with error and warning counts), layer and resource files.
- **Search**: customers, products (by path, layer name, qid, parameter, producer) and files.
- **Product**: the resolved product (per WMS layer variant) with an outline; hovering a value
  shows the file and line it comes from and links there. The outline offers the layer actions on layers
  written in the product file (others say where they are defined, copied by `ref:` or set by a variant).
  - **Resolved** is read-only; **Raw** is the product file itself, edited in place (save with Ctrl/Cmd-S).
    With a variant selected, an edit of a base-layer value asks whether it is for all variants or only
    the selected one (written as a variant override).
  - **Scale** (on isoband and isoline layers): the colour scale editor — limits, qids, classes and colours
    per band, split, merge, insert, shift, regenerate names, palettes and generated isolines; a scale
    copied by `ref:` says that an edit changes its original.
  - **Styles** (WMS): the product's styles and their overrides; selecting one previews it.
  - **Variants** (WMS): the variants table with each variant's overrides, editable.
- **File**: any configuration file, its issues, the products that use it and its duplicates; JSON and CSS
  files are edited in place like the product file.
- **Preview** (right-hand column of a product): the map (PNG or SVG) and legend from the SmartMet Server,
  time, level, style and size controls, before/after images of the session, refreshed after every save;
  **As the server sees it** compares the server's resolution of the product with Slayer's, stage by stage.
  **Display** (WMS) shows the layer as a display application does: a Leaflet map to pan and zoom, the layer in
  512 px tiles rendered by the server, animated with the time controls (the next two times preloaded), over a
  background and under a foreground chosen from the server's layers (its OpenStreetMap basemap and labels by
  default), each with an opacity slider; the choices are kept per server in the browser. See the
  [picture of the Display mode](docs/user-guide.md#watch-the-layer-as-a-display-shows-it).
- **Git** (panel; the checkout must be a git repository): **start a change** with a ticket (`PAK-123`)
  switches to `feature/PAK-123`, created from `origin/<default branch>` after a fetch. The panel lists the
  changed files with a diff of each; **commit** (offered only on a `feature/*` branch) takes the files you
  select and a message. The commit is gated by the linters: it runs them on exactly those files and refuses
  on an error, or when a linter that should run is unavailable; an explicit override is offered for both.
  Switching the branch (here or outside Slayer) clears the undo history. **Changes reach the default
  branch only through a pull request:** **Create pull request** pushes the feature branch (never forced) and
  opens the pull request with `gh` when it is installed and logged in, otherwise it gives the link to open
  in the browser. `gh` is optional. Merging stays on GitHub. A collapsed red **Emergency only** section can
  push the feature branch directly to the default branch, bypassing review, for a critical fix that cannot
  wait: you must type the branch name to confirm, the push is a fast-forward only (never forced), and the
  server logs a warning. Do not use it for normal work. The policy is the checkout's own: a project
  that does not use review (e.g. international projects) commits a `.slayer.json` at the checkout root with
  `{ "git": { "requirePullRequest": false } }`, and the direct push becomes an ordinary **Push to main**
  button with a plain confirmation (still never forced). Without the file, or with a broken one (reported
  in the server log), pull requests are required.
- **Linters**: the checkout's own eslint, stylelint, xmllint and vnu (vnu needs `java`) run on files below
  `wms/`, `dali/` and `csection/`; `resources/` is not linted by the editor because it cannot edit or commit
  there. `.json` and `.jsonc` go to eslint, `.css` to stylelint, other files to xmllint and vnu.
- **Suggestions**: a product offers "use include" (a block identical to an include file) and "variant of"
  (differs from other products only in a few values). The **duplication report** ranks duplicate files,
  repeated blocks and mergeable variant groups by how much they would shorten the configuration. Analysis is
  lazy: opening a product never starts it; **Check for suggestions** and the report do. After a change the
  previous results are shown as stale until a new analysis is done.
- **Refactoring** (four kinds, never automatic): **consolidate** identical files, **use include**,
  **extract include** (a repeated block into a new include file) and **merge into variants**. Each shows the
  full diff of every file it writes and a **proof of equivalence**: every affected layer resolves to the same
  name, title, abstract and stage-4 configuration before and after. A refactoring that fails its proof cannot
  be applied. With a SmartMet Server available, a **server check** then compares GetCapabilities and the
  stage-4 configuration of the affected layers before and after (the server waits up to 90 s for the change
  to show) and offers Undo on any difference; **Commit this refactoring** is available once the check has
  reported. A refactoring is one undoable batch; commit it separately from other changes. Refactoring is
  disabled while the checkout contains symbolic links below `wms/`, `dali/` or `csection/`: the proof
  compares files by path and cannot tell that two paths are one file.
- **History**: undo and redo in the status bar, across all files; an undo restores the files byte for byte.
- **Problems**: products with errors or warnings, sortable and filterable by issue code.

## Press products

Dali products with a `press` block (newspaper pages, see the WMS plugin's `docs/press-layers.md`) have two more
modes, and the press settings panel links to two maintenance views. The page is rendered by your SmartMet Server, so
the preview needs a server with press support; edits go to the files like any other edit (minimal changes, conflict
check, undo). The server sees a changed Dali file after about 10 s; the page is rendered again then.

- **Press** (`?mode=press`): the page as a canvas.
  - Select (V) picks a top-level group; Shift-click adds or removes; double-click enters a group (Esc leaves);
    Direct (A) picks one layer inside a group, or one station of a `pointgrid`.
  - Drag or arrow keys (Shift: 10) move: a `tag: "g"` group by its `translate`, `table`, `timetext`, `textblock`,
    `image`, `extreme` and `chart` by `x`/`y`, a station by its `place` (a pixel offset, so it stays at its town).
    Other layers are grouped (Ctrl-G) to move them; Shift-Ctrl-G ungroups.
  - The corner handle resizes a `chart`, an `image` (keeping its proportions unless Shift is held) or the wrap width
    of a `textblock`.
  - The layer list hides and locks layers on the page (not saved).
  - The property panel shows the documented settings of the selected layer (generated from `press-layers.md`:
    `npm run gen-press-schema -w @smartmet-layer-editor/core`); without a selection it edits the `press` block, the
    customer settings file (`press.settings`: switches and variables), the CMYK palette (`press.palette`, with the
    page colours not in it) and the template.
  - Time, run time and day shift of the render are entered in the toolbar (kept per product in the browser).
- **Customise** (`?mode=customise`, when the product has a `template`): only the fields the template exposes, with
  their labels, next to the page. A setting becomes a field with its ☆ in the property panel.
- **Locations** (`#/press-locations/<customer>`): every place of the customer's press products; renaming or moving a
  place changes all products at once.
- **Symbol sets** (`#/press-symbols/<customer>`): the sets with previews and usage, symbols referred to but missing,
  and switching a product to another set.

## Screenshots

The pictures were taken on a copy of the checkout with the managed SmartMet Server and its test data. The
[user guide](docs/user-guide.md) has more: search, the resolved and raw product, values at a point, the Display
mode, Capabilities and the help.

**Colour scale editor.** The colour of one band has been changed. The map on the right is already
re-rendered with the new colour, and the change can be undone from the status bar.

![The isoband scale editor with the map preview](docs/screenshots/scale.png)

**Shared files.** Before the first edit of a file that other products use too, Slayer lists those
products. From a product, it also offers a private copy of the file for that product only.

![The dialog listing the products that share a CSS file](docs/screenshots/shared-file.png)

**Layer actions.** Before a layer is deleted, its dependents are listed: here, the styles that use its qid.

![The delete dialog listing the styles that use the layer's qid](docs/screenshots/dependents.png)

**Variants.** A WMS product that publishes only its variants, with each variant's name, title and
overrides editable in the table.

![The variants table of a product](docs/screenshots/variants.png)

**Git.** A change on a feature branch: the changed file, its side-by-side diff, the lint result and
the commit form.

![The git panel with a diff and the lint result](docs/screenshots/git.png)

**Duplication report.** Duplicate files, repeated blocks and mergeable variant groups, ranked by how
much they would shorten the configuration.

![The duplication report](docs/screenshots/duplicates.png)

**Refactoring.** The preview of a consolidation: the diff of every file it writes or deletes, and the
proof that every affected product and variant resolves identically.

![A consolidation preview with its proof of equivalence](docs/screenshots/refactor.png)

**Problems.** Products with errors or warnings, sorted by count and filterable by issue code.

![The problems view](docs/screenshots/problems.png)

## Development

```sh
npm test                                        # unit tests of every package
npm run typecheck
WMS_CONF=~/wms-conf npm run test:checkout       # opt-in (includes the refactoring acceptance): checks against temporary copies of a real checkout
WMS_CONF=~/wms-conf SMARTMETD_REAL=1 npm run test:checkout   # also runs a real smartmetd (needs the RPMs)
```

UI with hot reload: start the server (`npm start -- --conf ~/wms-conf`), then run
`npm run dev -w @smartmet-layer-editor/ui` and open `http://localhost:5173/?token=<token printed by the
server>`. The dev server proxies `/api` to 127.0.0.1:8765 (with the server's own Host header, which
the server requires); if the server printed another port, run the dev server with `SLAYER_PORT=<port>`.

Packages: `packages/core` (configuration resolution, browser-safe), `packages/server` (the
`smartmet-layer-editor` command and its API), `packages/ui` (React UI).
