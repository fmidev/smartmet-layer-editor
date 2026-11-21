# WMS/Dali plugin: querydata vs grid engine option audit (2026-11-21)

Read-only scan of smartmet-plugin-wms master `b2dceaf7` (26.11.20-3), with the contour
engine, grid-files, grid-content and the grid engine read where a setting is applied there.
Nothing was built or run. Four parallel reviews read the code; "verified" marks the
findings re-read by hand afterwards, the rest rest on one reading of both paths.
Line numbers refer to `wms/` of that commit.

Already documented in `docs/grid-support.md` of the plugin and not repeated here:
`sampling`, `subdivide_min_cell_pixels`, smoother `size`/`degree` and savitzky-golay are not
applied on grid data; `tfp` fails on grid data; raster `interpolation` is grid only.

## Status after the fixes of 2026-11-21

Fixed in smartmet-plugin-wms 26.11.21-1, smartmet-engine-contour 26.11.21-1 and
smartmet-library-grid-files 26.11.21-1, each with a test that fails without the fix
(grid-content 26.11.21-1 only releases the earlier `MUL{...;0.0}` fix):

- 1.1 (contour engine), 1.2, 1.5, 1.6, 1.7, 1.8
- 2.1, 2.2, 2.3, 2.8, 2.9, 2.14, and of 2.17 the producer search and the arrows with `.raw`
- 3.3 (the first visible grid layer decides the projection; a grid layer's own projection
  is still replaced by it)
- all of section 4 except `animation_enabled`/`animation_effects` and the grid producer hash
- of section 5: `intersect.level` with querydata, the missing-parameter guard (no test),
  the debug print

Not a difference after all: 2.6 (`crs: "data"` works for grid arrows, numbers and symbols;
the projection is resolved in a first pass).

Not fixed. Slayer warns where a product setting is involved (`grid-unsupported`,
`querydata-unsupported`):

| Items | Why not |
|---|---|
| 1.3, 1.4 (U/V rotation on grid) | Point queries do not return the grid-relative flag, and the test data has no grid-relative winds to test with |
| 1.9 (GeoTIFF half pixel), 1.10 (cell units) | Follow from the grid engine resampling to the output grid; a change of the query geometry |
| 2.4, 2.5 (direction offset, layout "data") | Need grid data at the positions before the query; new code, not a correction (Slayer warns) |
| 2.7 (stream `crs: "data"` on querydata) | Not done |
| 2.10, 2.11, 2.12, 2.13 (MVT, data tiles, heatmap, Hovmoeller for the other source) | Missing features (Slayer warns about heatmap and Hovmoeller) |
| 2.15, 2.16 (grid-only level settings on querydata, fractional level) | Semantics of the two data models (Slayer warns) |
| 2.18, 2.19, 3.4, 3.8, 3.9, 3.10 | Not done |
| 3.1, 3.2 (source selection in capabilities and per layer) | Need `primaryForecastSource` set differently from the test configuration to test |
| 3.5, 3.6, 3.7 (unknown origintime, elevation validation, elevation_unit inheritance) | Behaviour changes that need a decision; 3.7 needs metric level test data |

## 1. Wrong output

| # | Setting | Querydata | Grid | Evidence |
|---|---|---|---|---|
| 1.1 | `multiplier` **and** `offset` together (any `unit_conversion` with both, e.g. C→F) on isoband/isoline/`intersect` | **Wrong**: the contour engine converts the limits back with `limit / a - b`; the inverse of `a*x+b` is `(limit - b) / a`. An isoline at 50 °F is drawn at -4.2 °C instead of 10 °C | Correct (`SUM{MUL{p;a};b}`) | verified: engines/contour `Options.cpp:79-96`, `GridQueryTools.cpp:65-69` |
| 1.2 | Isoband without `lolimit` and `hilimit` (the missing-data band), also in `intersect` | Missing-data area | **All valid data** (-1e9…1e9) | verified: `IsobandLayer.cpp:126-142` |
| 1.3 | Arrow `u`/`v` on rotated/Lambert/polar data | Rotated to true north (possibly twice: the querydata engine already rotates `WindUMS`/`WindVMS`, `ArrowLayer.cpp:117`; needs a test) | **Not rotated**: point queries never return `grid.original.relativeUV` | `ArrowLayer.cpp:347-361`, `:303-307` |
| 1.4 | Stream `u`/`v` on such data | True north (engine) | **Not rotated** | `StreamLayer.cpp:178-192` |
| 1.5 | Arrow `u`/`v` outside the data area | Skipped | **Drawn as huge arrows**: missing is tested as `kFloatMissing` (32700) but grid uses `ParamValueMissing` | verified: `ArrowLayer.cpp:100`, `:410` |
| 1.6 | Arrow without `speed` | Speed 0 | Speed 10 (affects `minrotationspeed`, `arrows` classes) | verified: `ArrowLayer.cpp:214`, `:383-386` |
| 1.7 | Isolabel `label.orientation: "auto"` with `multiplier`/`offset` | Compares raw values with converted isovalues: labels never flipped | Works, except with a negative multiplier | `IsolabelLayer.cpp:1149-1160`, `:1227` |
| 1.8 | Stream with `interval_start` | Time shifted back by the interval (`getValidTimePeriod().begin()`) | `getValidTime()` | verified: `StreamLayer.cpp:564`, `:379` |
| 1.9 | GeoTIFF of the same tile | Samples pixel centres | Samples corner to corner, same GeoTransform: up to half a pixel shift | `GridDataGeoTiff.cpp:203-209`, `:83-89` |
| 1.10 | `interpolation: nearest/discrete/midpoint`, `extrapolation`, smoother `radius`, `subdivide` | Work on native cells | Work on the output pixel grid, after a bilinear resampling (intermediate classes can appear; cell counts mean pixels) | `GridQueryTools.cpp:191-231` |

## 2. Works for one source only (silently, or with a misleading error)

| # | Setting / feature | Querydata | Grid | Evidence |
|---|---|---|---|---|
| 2.1 | `intersect` on isoline and isolabel layers | Works | Uses the **querydata** overload: fails, or intersects with a same-named querydata producer | verified: `IsolineLayer.cpp:346`, `Intersection.cpp:422` |
| 2.2 | `positions.intersect` (number, symbol, arrow) | Works | Same: always the querydata overload | verified: `Positions.cpp:618` |
| 2.3 | `intersect.producer` | Used | Ignored; its hash asks the querydata engine and may throw | verified: `Intersection.cpp:237`, `:422`, `:529` |
| 2.4 | `positions.directionoffset` | Works | Ignored (`!theQ` → return) | verified: `Positions.cpp:133` |
| 2.5 | `positions.layout: "data"` | Works | Draws nothing | verified: `Positions.cpp:831` |
| 2.6 | `crs: "data"` on arrow, number, symbol | Works | Nothing drawn (`if (wkt == "data") return;`, probably throws earlier) | verified: `ArrowLayer.cpp:1093`; `NumberLayer.cpp:575`, `SymbolLayer.cpp:714` |
| 2.7 | `crs: "data"` on stream | Fails (no `projection.update(q)`) | Works | `StreamLayer.cpp:522-534` |
| 2.8 | Symbol layer with `symbol` but no `parameter` | Draws the symbol at every position | Draws nothing | verified: `SymbolLayer.cpp:671-672` |
| 2.9 | Points outside the image + margins (keyword, latlon, station, graticule layouts) | Filtered out | Kept: counted in `minvalues`, compete in `mindistance`/`priority` | `NumberLayer.cpp:107` vs `:184-197` |
| 2.10 | MVT output of isoband, number, symbol, arrow | Works | Empty layer, no error (isoline MVT works) | verified: `IsobandLayer.cpp:1290-1292`, `NumberLayer.cpp:875` |
| 2.11 | Data tiles (all layers); two-band arrow GeoTIFF | Not supported: error, or grid data of a same-named producer | Works | `DataTile.cpp:297-407`, `ArrowLayer.cpp:1729` |
| 2.12 | `heatmap` on an isoband whose source resolves to grid | Works | Ignored | `IsobandLayer.cpp:982` |
| 2.13 | Hovmoeller layer | Works | "no querydata available" | `HovmoellerLayer.cpp:265` |
| 2.14 | Time layer alone, or before the data layer | Works | "Parameter not set for time-layer": needs an earlier grid layer's parameter | `TimeLayer.cpp:391-392` |
| 2.15 | `pressure`, `levelId`, `elevation_unit`, `forecastType`, `forecastNumber`, `geometryId` | Silently ignored (`"pressure": 850` draws the first level) | Used | `GridQueryTools.cpp:104-136` |
| 2.16 | Fractional or nonexistent `level` | Exact; nonexistent is an error | Truncated to int; nonexistent gives an empty layer | `GridQueryTools.cpp:116` |
| 2.17 | `.raw` parameter suffix | Not handled | Stripped, but nearest neighbour is not applied to point layers; breaks arrow result matching (`"direction": "X.raw"` → no arrows) and the producer-list check compares the unstripped name | verified (producer check): `GridQueryTools.cpp:58`; `ArrowLayer.cpp:452-459` |
| 2.18 | Raster with a metaparameter or function | Fails (plain parameters only) | Works | `RasterLayer.cpp:74-77` |
| 2.19 | Expires header | Follows the data | Always now + 1 h | verified: `State.cpp:347…540`, `Plugin.cpp:329` |

## 3. Source selection and WMS protocol

| # | Topic | What happens | Evidence |
|---|---|---|---|
| 3.1 | WMS capabilities class | A grid capabilities layer is made only when the product literally says `"source": "grid"`. With `primaryForecastSource = "grid"` or automatic detection, Dali renders from grid but the WMS layer is built from querydata metadata: dropped, or advertised with querydata times and levels | verified: `ogc/LayerFactory.cpp:506-520`, `Properties.cpp:136-150` |
| 3.2 | Source detection level | `isGridProducer()` is evaluated once at product level; a layer's own `producer` does not switch the path. The docs say per layer | verified: `Properties.cpp:136-150`, `:194` |
| 3.3 | Projection of grid layers | Every grid layer gets the first layer's projection; if the first layer is not a visible grid layer the projection is empty. A grid layer's own `projection` is discarded | verified: `Layers.cpp:211-232`, `:261` |
| 3.4 | Default time (no `TIME`, or `current`) when all data is in the past | Querydata observations/analyses default to the latest time; grid layers to the **oldest** | verified: `ogc/QueryDataLayer.cpp:79,145`; never set in `ogc/GridDataLayer.cpp` |
| 3.5 | Unknown `origintime` outside WMS GetMap (Dali, WMTS, tiles) | Querydata errors; grid silently draws another model run, while grid GetFeatureInfo errors | `GridQueryTools.cpp:85-97`, `Layer.cpp:1067-1077` |
| 3.6 | Invalid `ELEVATION` on a single-level layer | Querydata: InvalidDimensionValue; grid: accepted and queried | `ogc/GridDataLayer.cpp:392,423` |
| 3.7 | `elevation_unit` at product/view level | Capabilities use it, rendering does not inherit it | verified: `Properties.cpp:210-212`, `ogc/LayerFactory.cpp:551` |
| 3.8 | Grid producer missing or without ready data | Querydata layer disappears; grid layer stays, advertised without a time dimension, and rendering fails later | `ogc/GridDataLayer.cpp:613-663` |
| 3.9 | Capabilities Last-Modified / expiry | Follow querydata; do not move when grid data arrives | `ogc/QueryDataLayer.cpp:160-190` |
| 3.10 | Dali capabilities `time` node | Querydata only (documented) | `DaliCapabilities.cpp:213-240` |

## 4. Settings missing from the ETag (stale cached responses, both sources)

- Raster `direction` and `speed` (verified, `RasterLayer.cpp:925-975`); `data_borders` `steps`/`step_increase`; rain painter `step_x`.
- Stream `u` and `v` (verified, `StreamLayer.cpp:758`).
- Isoline/isolabel `areaunit` (verified); `intersect.smoother`.
- Symbol `minvalues`; `label.locale`; `animation_enabled`/`animation_effects`.
- Hovmoeller layer has no hash of its own at all.
- Grid ETag data part: producer hash cached 120 s, and 0 when the content server lookup fails.

## 5. Broken the same way on both sources

- `intersect.level` has no effect; `origintime` is not passed to `intersect`.
- Grid `intersect` without a `parameter` dereferences an empty optional (querydata tolerates it), and ignores `geometryId`/`levelId`/`forecastType`/`forecastNumber`.
- Arrow MVT ignores `multiplier`/`offset`; number/symbol MVT ignore `level`.
- Arrow u/v GeoTIFF: no `multiplier`/`offset`, no rotation.
- `ArrowLayer.cpp:1326` has a leftover `std::cerr` debug print.
- Docs: `disable_wms_time_dimension` is read by the PostGIS layer only; `timestep` applies to grid too; level flags follow `pressure`/`elevation_unit`, not `elevation`.

## 6. Checked and consistent

Time, `time_offset`, `origintime` forwarding, integer `level`, margins, `clip`, css/attributes,
`minresolution`/`maxresolution`; isoband/isoline members, limits, `autoqid`/`autoclass`,
isovalue generation, `inside`/`outside`, `filter`, `precision`, `minarea`/`areaunit`,
`closed_range`, interpolation name parsing, `multiplier` alone and `offset` alone; all label
settings, symbol/number selection by value, `mindistance`/priority, arrow `scale`, flops,
`flip`, `fixedspeed`/`fixeddirection`, `minrotationspeed`; stream length and step settings;
raster painters, borders, shadows, land/sea settings, compression; time layer formatting;
WMS TIME parsing and validation, interval dimensions, reference-time forwarding,
GetFeatureInfo value conversion.

Not covered: `ogc/LayerHierarchy.cpp`, `ObsGridLayer`, aggregation functions in parameter
names on grid data, and time interpolation between data times.
