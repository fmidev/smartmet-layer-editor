# Slayer

Slayer (SmartMet Layer Editor, `smartmet-layer-editor`) is a local editor for SmartMet Server WMS and Dali configuration (a checkout such as
`~/wms-conf`). This version is a read-only browser: it resolves products the way the server does
(includes, references, substitutions, WMS layer variants) and shows where every value comes from.
It never writes to the checkout.

## Requirements

Node.js 22.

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

## What it shows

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
WMS_CONF=~/wms-conf npm run test:checkout       # opt-in: checks against a real checkout (read only)
```

UI with hot reload: start the server on its default port 8765 (`npm start -- --conf ~/wms-conf`),
then run `npm run dev -w @smartmet-layer-editor/ui` and open `http://localhost:5173/?token=<token printed by the
server>`. The dev server proxies `/api` to 127.0.0.1:8765 (with the server's own Host header, which
the server requires).

Packages: `packages/core` (configuration resolution, browser-safe), `packages/server` (the
`smartmet-layer-editor` command and its read-only API), `packages/ui` (React UI).
