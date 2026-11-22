# Press mode, step 1: the page canvas — design

Status: approved direction (user, 2026-11-21: "One tool — build the Press editor into Slayer"; go-ahead relayed by
the press-mode session 2026-11-22). Branch `dalipress`, local only, never pushed until the Press mode is done.

## Intent

The Press editor of the WMS press design (WMS `dalipress` branch, spec §7.9) lives in Slayer. Step 1 is the
free-form page canvas for Dali press products: the rendered page, Illustrator-style selection, moving, grouping. It
replaces hand-editing `translate(...)` values in the product JSON.

Sources: WMS `dalipress` `docs/press-layers.md` (fields; §8 groups, §11 editor support), example products in
`wms-conf/.claude/worktrees/dalipress/dali/customers/press/products/dalipress/`.

## Goals / non-goals / anti-goals

Goals (step 1)
- A **Press** mode of the product view for Dali products (`#/product/<file>?mode=press`).
- The page rendered by the SmartMet Server as SVG with `qidattributes=1`, shown inline so elements can be picked.
- Selection like Illustrator: click selects the top-level item (the outermost qid-marked layer under a view);
  shift-click extends/reduces; double-click on a group enters it (isolation; Esc or double-click outside leaves);
  the **direct-select** tool (A) picks the deepest marked element; selection tool is V.
- Move by dragging or arrow keys (1 unit, Shift 10): only the selected layers' `attributes.transform` translate
  changes; other transform parts (rotate, scale) stay.
- Group (Ctrl-G) selected siblings into a new `tag: "g"` layer; Ungroup (Shift-Ctrl-G) a `g` group.
- Layer list: the product's view/layer tree (qid, type) with selection sync and session-only hide/lock.
- All writes go through Slayer's `/api/edit` (minimal diffs, conflict check, one undo step per action).

Non-goals (later steps)
- Template customiser, maintenance views, property panels for press layers, CMYK palette editor, page size/bleed,
  resizing, rotating, editing nodes that are not written in the product file (includes/refs: shown read-only).

Anti-goals
- Rewriting the whole product file, or touching nodes other than the selected ones.
- Running scripts from the rendered SVG (it is sanitised before it is inlined).

## Approaches

1. **Inline server SVG + data-qid (chosen).** Exact geometry from the renderer; hit-testing by `data-qid`;
   bounding boxes from `getBBox`.
2. Boxes from layer JSON over the PNG preview: rejected — groups are placed by transforms and have no size.
3. A separate canvas application: rejected by the "one tool" decision.

## Design

Core (`packages/core/src/press/`, pure, unit-tested)
- `transform.ts`: parse a transform attribute, read/add a translate, format numbers compactly.
- `model.ts`: the press tree of a product's raw JSON: views → layers → nested `layers`, each node with qid, kind
  (`layer_type` or `tag`), JSON path, whether it is a `g` group, its translate.
- `edits.ts`: `moveEdits(json, qids, dx, dy)`, `groupEdits(json, qids, newQid)`, `ungroupEdits(json, qid)` →
  `JsonEdit[]` or a refusal reason. Group: the selected layers must be siblings in one `layers` array; the new
  group goes where the first of them was, with `translate(0,0)`. Ungroup: allowed when the group's own
  attributes are only `transform` and either its translate is 0,0 or every child can take a transform (has or can
  get `attributes.transform`); children are re-inserted in place with the group's translate added to theirs.
  Unique qids are generated (`group`, `group_2`, ...).

Server
- `/api/preview/map` gets `qid=1` → passes `qidattributes=1` to Dali (svg only).

UI (`packages/ui/src/components/press/`)
- `PressView`: loads the product file (`/api/file`), the SVG (`/api/preview/map?format=svg&qid=1`), sanitises
  and inlines it; overlays selection boxes; handles tools, drag, keys; saves with `saveBatch`; reloads on save or
  file change events.
- `PressLayers`: the layer list.
- `sanitizeSvg`: removes `script`, `foreignObject`, `on*` attributes and `javascript:` hrefs.
- A "Press" tab in the product view's mode switch for Dali products.

## Left to the builder

Visual styling, exact keyboard set beyond the above, how unsaved-drag previews look.
