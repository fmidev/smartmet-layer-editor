# Press regional maps: groups of municipalities, simplified together

## Intent

Many local maps of press products show the paper's region: a group of municipalities (often about a maakunta),
filled, with the municipality lines inside, simplified heavily — that reads best in print (for example Ylä-Savo for a
local paper: Iisalmi, Keitele, Kiuruvesi, Lapinlahti, Pielavesi, Sonkajärvi, Vieremä). The converted products
draw no such region today. The editor should let the user pick the municipalities from the GIS database and the
simplification, with one shared setting suggested for every regional map. It must work anywhere in the world
(Somalia and eastern Africa, Peru and western South America), given polygons of the areas in the database.

## Goals, non-goals, anti-goals

- Goal: a region = a set of polygons of one table, drawn filled with its inner lines, simplified so that shared
  borders stay one line (no slivers or gaps between neighbours, even at heavy simplification).
- Goal: one simplification setting, in pixels of the page, suggested for all regional maps of a customer, and
  "apply to all regional maps".
- Goal: picking municipalities by name, grouped by maakunta (or another grouping column), whole groups at once.
- Non-goal: the Finland and Europe maps (they share a common map already).
- Non-goal: loading new data. Worldwide regions need admin-1 polygons in the database (below); loading them is a
  database task outside this work.
- Anti-goal: shapes frozen into product files (approach B): a region is a database query, like the existing shapes.
- Anti-goal: per-polygon simplification of a region (what exists today): heavy tolerances separate the neighbours.

## Approaches

- **A, chosen by the user (2026-11-28): server-side regions.** The GIS engine learns to simplify the polygons of
  a Map query as a coverage (GEOS `GEOSCoverageSimplifyVW`, GEOS 3.13 here), WMS reads the new option from a
  Map spec, and a region is a shape file like `layers/shapes/finland.json`. Follows the existing pattern; any
  polygon table works; boundary updates in the database reach every product.
- B: Slayer queries PostGIS (`ST_CoverageSimplify`) and writes finished geometry into the product files. Rejected:
  a second way of drawing maps, frozen snapshots, inline geometry the press layers cannot read yet.

## Design

### 1. GIS engine (`brainstorm/engines/gis`)

- `MapOptions` gets `bool coverage = false`.
- In `getShape` (the path of weather map `background`, `overlay`, `inside`/`outside`), when `coverage` is true and
  the simplifier is active, the simplifier step is replaced by a coverage simplification of the polygons read
  (the rows of the query, as `PostGIS::read` returns them in its collection, not dissolved):
  `GEOSCoverageSimplifyVW(collection, tolerance, preserveBoundary = 0)`. The tolerance is the simplifier's own,
  converted from pixels with the bbox as today, in linear units (the square root of the area threshold the VW
  simplifier uses now, so one number means the same in both).
- `coverage` without an active simplifier does nothing; `minarea` and `mindistance` still apply before it (a
  per-polygon `mindistance` would break the coverage: with `coverage` it is applied after, or refused — the
  builder's call, documented).
- `coverage` is part of the cache key.
- The input is checked once per cache fill (`GEOSCoverageIsValid`); an invalid coverage is logged as a warning
  naming the query and simplified anyway (builder's check, 2026-11-28: the Ylä-Savo municipalities of
  `fminames.kunnat` are a valid coverage; the whole table has 2 invalid edges).
- Unit test: two adjacent squares sharing a jagged edge; after coverage simplification the shared edge is one line
  (identical coordinates in both, no gap), with fewer vertices.

### 2. WMS (`brainstorm/plugins/wms`)

- `Map.cpp` reads `"coverage": true|false` (bool, else throws) into the options and its hash; reference.md
  documents it next to `simplifier`/`tolerance`.
- A regional map in a press weather map: the region's shape file as the `background` map (fill), as an
  `overlay` (the lines) and as the `inside` mask (contours stop at the region's edge; my call), e.g.
  `{"schema": "fminames", "table": "kunnat", "where": "kuntano IN (140, 239, 263, 402, 595, 762, 925)",
  "simplifier": "visvalingam_whyatt", "tolerance": 6, "coverage": true}` in
  `layers/shapes/regions/yla-savo.json`. A test product draws Ylä-Savo with its lines (svg_flat check).

### 3. Slayer

- **Region sources** — tables a region can be picked from (each may carry its own connection; `--gis` is the
  default; my call), in the Slayer user configuration (`regions.sources`),
  with a built-in default for Finland:
  `{id: "fi-kunnat", title: "Finnish municipalities", pgname?, schema: "fminames", table: "kunnat",
  key: "kuntano", name: "kuntanimi", group: "maaknimi"}`. Worldwide sources are added the same way once their
  polygons are loaded (e.g. Natural Earth `admin_1_states_provinces` with `adm1_code`, `name`, `admin`).
- **Database reads** through `psql` (run.ts, no shell; the connection from `--gis <host:port/db>` or the user
  configuration; the password from `~/.pgpass`, never stored by Slayer). Identifiers are checked as SQL
  identifiers; the only query is `SELECT key, name, group FROM schema.table ORDER BY group, name`. Without a
  connection the region picker says so.
- `GET /api/press/region-sources` and `GET /api/press/regions?source=<id>`: the sources, and the areas of one
  (key, name, group).
- **The map's area.** A regional map needs an `area` (projection and bbox) placing the region on the page.
  Decided by the user (2026-11-28): *fit the map to the towns*. When the weather map's towns are hand-placed
  (`place: {x, y}`, as in every converted local map), the picker fits the area to them: each town has both its
  coordinates and its position on the page, so the projection (EPSG:3067 in Finland, else a local UTM zone or a
  transverse Mercator centred on the region) and the bbox are chosen by least squares to put every town where it
  already is; the towns keep their places and the region is drawn under them. The fit's residual (the largest
  distance of a town from its projected place, in page units) is shown; a large one says the old map was not in
  that projection. A map without hand-placed towns gets the area of the region's bounding box with a margin,
  and its towns are projected as usual. The area is written inline in the weather map.
- **The region form** in the weather map form: *Region…* opens a picker: the areas grouped (a group's box picks all
  of it), a search, the chosen ones listed; a name (file name under `layers/shapes/regions/`); the simplification
  (tolerance in page pixels, a slider and a number) and minarea. It writes the shape file and sets the map's
  `background` and an `overlay` to it (fill and line attributes from the customer's existing local maps, else
  plain defaults; the published pages draw a beige fill with thin white lines and no separate outer edge, so one
  line style suffices); an existing region file opens in the picker with its areas ticked.
- **Preview**: while the picker is open, the weather map is rendered with the region substituted (the probe
  renders with `subst` that exist for the suggestions), so the tolerance can be tried before anything is saved.
- **The shared setting**: the picker starts from the customer's setting — the tolerance most of the customer's
  region files use, else the built-in default — and offers *Apply to all regional maps* (one edit of every region
  file of the customer: tolerance and minarea together; my call).
- **The default** is found by the builder by laying the published pages over test regions (the reference overlay)
  for at least three products, and recorded in the spec when found.
- Help: the weather map form's topic gets the region rows.

## Constraints

- Nothing pushed; the WMS and engine work goes through the same review as the other press work.
- No newspaper-proprietary symbols, maps or fonts in fixtures; test regions use public municipality data.
- Passwords only in `~/.pgpass`.
- `fminames.kunnat` has about 2013 municipalities (Juankoski, merged into Kuopio in 2017, is still there): the
  regions of today's papers may need a newer table; until then the picker shows what the table has.

## Left to the builder

- `mindistance` with `coverage` (after or refused).
- The least-squares fit of the area to the towns (scale, rotation-free offset in the chosen projection).
- Who does the C++ (engine and WMS) and the Slayer parts, and in what order; the Slayer part can start against
  the engine change in a local build.
- The fill and line attributes when the customer has no local maps to copy them from.
