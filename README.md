# Slayer

Slayer (SmartMet Layer Editor, `smartmet-layer-editor`) is a local editor for SmartMet Server WMS and Dali
configuration (a checkout such as `~/wms-conf`). It resolves products the way the server does (includes,
references, substitutions, WMS layer variants), shows where every value comes from, and edits the files
with minimal, formatting-preserving changes.

Features:

- **Editing**: product and layer JSON and CSS are changed in place; only the bytes that must change change.
- **Colour scales**: edit isoband and isoline scales (colours, splitting and merging bands, palettes) with the CSS they use.
- **Styles and variants**: edit styles and WMS layer variant overrides.
- **Layer actions with dependents**: add, rename, copy and share layers; the products that use a shared file are listed before it is changed, and a private copy can be made.
- **Conflicts and undo**: every write checks the file has not changed meanwhile (a conflict shows the current text); every edit can be undone and redone.
- **Preview**: maps and legends rendered by a SmartMet Server on the same checkout, with a comparison to what the server sees.

## Requirements

Node.js 22. For the preview, SmartMet Server RPMs: `smartmet-server`, `smartmet-plugin-wms` and the engines
`smartmet-engine-querydata`, `-contour`, `-gis`, `-geonames` and `-avi`.

## Install and run

```sh
npm ci && npm run build
npm start -- --conf ~/wms-conf
```

or, to have a `smartmet-layer-editor` command:

```sh
npm link
smartmet-layer-editor --conf ~/wms-conf
```

Open the URL it prints (`http://127.0.0.1:8765/?token=…`). The server listens on 127.0.0.1 only and
the token is new each time it starts: after a restart open the new URL; tabs still open from
the previous run get 401 errors.

Options:

- `--port <n>`: the port (default 8765; `0` picks a free one).
- `--no-watch`: do not watch the checkout for changes. By default edits made elsewhere (your
  editor, `git checkout`) show up in the open views and the index is rebuilt.
- `--smartmet <url>`, `--no-smartmet`, `--smartmet-engines <dir>`, `--smartmetd <path>`: see Preview.

## Preview

By default Slayer starts a `smartmetd` on the same checkout (its WMS root is `<conf>/wms`, its Dali root
`<conf>/dali`) and shows its maps and legends next to the product. Its state is in the status bar and it
can be restarted there.

- `--smartmet <url>`: use an already running SmartMet Server instead (not started or stopped by Slayer).
- `--no-smartmet`: no preview, nothing is started.
- `--smartmet-engines <dir>`: a directory with your engine configuration files for the managed server.
- `--smartmetd <path>`: the `smartmetd` executable to run (default: the installed one).

Most real products need real data. The engine configurations Slayer generates by default use the FMI test
database (`smartmet-test:5444`) and the test data in `/usr/share/smartmet/test/data`, so only products
that the test data can render work (for example `fmi:ecmwf:europe:precipitation` at 2008-08-05T12:00:00Z).
To preview products that use your own data, give engine configurations that point at it with
`--smartmet-engines`.

Edits reach the preview without a restart: a product's WMS JSON immediately, CSS and Dali files within about
10 to 12 seconds, and new WMS layers appear in GetCapabilities after about 35 seconds.

Security: `smartmetd` has no bind option and listens on all interfaces (it binds `tcp::v4()`), unlike
Slayer itself. Use a host firewall, `--no-smartmet` or `--smartmet <url>` if that is a concern. A Slayer
that is killed with SIGKILL can leave its `smartmetd` running: find it by the PID shown in the status and
kill that.

## Status

Phases 1 to 4 are done: the read-only browser, editing with colour scales, styles, variants and layer
actions, conflicts and undo, and the preview. Phase 5 (git and linters) and phase 6 (suggestions and
refactoring) are not done yet.

## What it shows and does

- **Tree**: roots, customers, products (with error and warning counts), layer and resource files.
- **Search**: customers, products (by path, layer name, qid, parameter, producer) and files.
- **Product**: the resolved product (per WMS layer variant) with an outline; hovering a value
  shows the file and line it comes from and links there. **Raw** shows the file itself.
- **File**: any configuration file, its issues, the products that use it and its duplicates.
- **Problems**: products with errors or warnings, sortable and filterable by issue code.

## Development

```sh
npm test                                        # unit tests of every package
npm run typecheck
WMS_CONF=~/wms-conf npm run test:checkout       # opt-in: checks against temporary copies of a real checkout
WMS_CONF=~/wms-conf SMARTMETD_REAL=1 npm run test:checkout   # also runs a real smartmetd (needs the RPMs)
```

UI with hot reload: start the server on its default port 8765 (`npm start -- --conf ~/wms-conf`),
then run `npm run dev -w @smartmet-layer-editor/ui` and open `http://localhost:5173/?token=<token printed by the
server>`. The dev server proxies `/api` to 127.0.0.1:8765 (with the server's own Host header, which
the server requires).

Packages: `packages/core` (configuration resolution, browser-safe), `packages/server` (the
`smartmet-layer-editor` command and its API), `packages/ui` (React UI).
