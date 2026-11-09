# Phases 3–4 (editing, preview) — execution notes

Plan: `docs/superpowers/plans/2026-11-09-phase3-editing.md` (14 tasks plus Task 8b, executed 2026-11-09 with subagent-driven development: one implementer and one reviewer per task, then a final whole-branch review). Spec: `docs/superpowers/specs/2026-11-07-wms-editor-design.md`. SmartMet Server probe: `docs/superpowers/smartmetd-probe/FINDINGS.md`.

## Rulings (decisions that amend or fill in the plan)

- **R1** ProductDto carries the product file's exact `text` and `hash`; FileDto carries `hash` (SHA-256 of the raw bytes). The UI runs core's text-level edit functions on it.
- **R2** Colour scale operations run on the server (`POST /api/scale/op`), through the same batch writer as `/api/edit`: same conflict check, undo, serialisation and confinement.
- **R3** Styles view data comes from `GET /api/styles` (core `styleModel` on the server).
- **R4** Layer schema:
  - isolabel inherits isoline settings and icemap inherits postgis settings, following the C++ class hierarchy;
  - `null` layers and layers without `layer_type` (style overrides) are not schema-checked;
  - `#####` subsections are folded into their layer.
  - On the real checkout this reduced the warnings from 2,311 to 16.
- **R5** qid uniqueness for Add qid and Duplicate is checked against the whole resolved product (all variants, case-insensitively), not only the product file.
- **R6** `detectPattern` infers naming patterns from closed bands only. Open-ended bands keep their names on rename, split, merge and insert, never getting names like `X_30_inf`.
- **R7** Scale operation refusals throw `ScaleOpError`; the server answers 422.
- **R8** New dependency `@codemirror/commands` 6.11.1 (editor undo and keymap).
- **R9** core (including postcss) is in the UI bundle, about +150 kB, because the UI runs core's edit functions.
- **R10** From the user's remark "A layer action may modify the behaviour of another layer, since layers can be used as masks":
  - Layer actions first show the layer's dependents:
    - layers using SVG ids the layer writes (`url(#id)`, `href="#id"`), with the ids modelled exactly as the server writes them;
    - `ref:` paths into or after the layer;
    - styles and variant keys using its qid.
  - Delete is allowed after the dependents are shown. Moves, inserts and deletes that would retarget a `ref:` are refused.
  - Duplicate renames copied ids and qids. It refuses copies that would repeat ids coming from includes or `autoqid`.
- **R11** The default managed SmartMet Server depends on the FMI test database (`smartmet-test:5444`): geonames and avi need it at start-up, even with mock geonames. Without the database, start-up fails and the error names the reason, with a hint to use `--smartmet-engines` or `--smartmet`.
- **R12** smartmetd listens on all interfaces. `brainstorm/server` `Server.cpp` binds `tcp::v4()` and has no bind option. The managed mode stays the default, as the user asked; the CLI and the UI status show a warning, and the README documents it. The real fix is a listen-address option in smartmetd.
- **R13** WMS products with variants are compared with the server at stage 4 only. The server applies variants at every stage; core applies them at stage 4.

## Real configuration problems found in ~/wms-conf (2026-11-09)

- **53 references to SVG ids that nothing in the product defines.** The server cannot resolve them either; this was checked against the WMS plugin source.
  - `url(#borderclip)` ×43, in 31 files, e.g. `dali/customers/fmi/products/frontpage_rain.json`;
  - legend references to ids defined only in other products (`windlegend`, `temperaturedifferencelegend`, `visibilitylegend`);
  - `northfinlandmask`, defined only in the Dali product;
  - 4 masks that `use` an isoband layer's qid (`#l1`, `#l`) in the aila_preop and bris_preop dewpointtemperature products and the era5 f50/f100-mrr-kgm2 products. Isoband layers never write their own qid as an id, only `<qid>.<band>` path ids, so these masks are empty on the server too.
- **16 layer settings not in the plugin reference** (5 names): `sampling` (arrow) ×8, `format` (legend) ×3, `filter` (number) ×2, `minarea` (number) ×2, `inside` (number) ×1.
- **21 point isobands** (written with `value`) in 3 legend files. They are now edited through `value`.

## Parked minor items

- Scale ops:
  - `moveClasses` may `setDecl` on a target class still used by a band of the same scale that is not moving;
  - a split of a `-inf..inf` band shares one class between both pieces;
  - a bands file shared with a product that sets no CSS does not count as sharing classes.
- Server:
  - `/api/file` reads a whole too-large file just to hash it;
  - undo history is capped by entry count, not bytes;
  - the read-only guard's regex requires a `name(` call form.
- UI editing:
  - after making a private copy, the editor is briefly editable before navigation (the leave guard asks);
  - ignoring a change event that carries our own last hash can leave a stale base hash, which gives a 409, not a loss;
  - the `..` check also refuses names like `a..b.json`.
- SmartMet Server:
  - an editor killed with SIGKILL leaves smartmetd running (Node has no PDEATHSIG);
  - there is a small race between picking a free port and smartmetd binding it; Restart recovers.
- Preview: FileView shows no preview; the preview belongs to product views.
- `npm audit`: 3 moderate advisories (`@fastify/static` 10.1.10 fixes them and becomes eligible under the 2-week rule on 2026-11-18).

## Results

- Tests:
  - unit and component: core 500, server 145 (+ opt-in), ui 147;
  - typecheck and build are clean.
- Whole-checkout editing acceptance on a temporary copy of ~/wms-conf:
  - six edit kinds, each byte-exact;
  - the repository's eslint and stylelint report no new problems;
  - undo restores the copy byte for byte;
  - ~/wms-conf is unchanged.
- Real SmartMet Server, managed, on a copy of the full checkout:
  - ready in about 5.5 s;
  - GetCapabilities is 490 kB (106 layers);
  - a CSS edit shows in the rendered map within about 7 s;
  - undo restores the copy exactly;
  - after a crash, Restart works;
  - no smartmetd process is left running.
