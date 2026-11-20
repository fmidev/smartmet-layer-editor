# Gridded point observations in Slayer — plan

Date: 2026-11-20
Status: draft, revised 2026-11-20: gridding settings in the layer configuration repository (§1),
named variants allowed on the main branch (§1.5)

## 0. What exists

The server side is done and pushed (gis 26.10.26, WMS 26.10.26):

- `Fmi::PointGridding` (gis, `docs/gis-pointgridding.md`): height + TPI (+ sea fraction)
  regression fitted locally, optimal interpolation (or Barnes passes) of the residuals,
  leave-one-out gross error check, `lowerLimit`/`upperLimit` applied inside the analysis,
  optional forecast background.
- WMS plugin `wms/gridding/` (`docs/gridding.md`): a `gridding` group in **wms.conf** defines
  gridded producers (`source` observations or point querydata, `dem`, `sea_fraction`, times,
  and `parameters` with `method`, `prior_lapse_rate`, `qc_threshold`, `lolimit`, `hilimit`,
  `oi_*`, `residual_sigmas`, `use_sea_fraction`, `background`...). The result is an
  in-memory querydata, so the **isoband, isoline and isolabel** layers of WMS/WMTS/Tiles use a
  gridded producer like any querydata producer (`"producer": "obs_europe"`).
  Capabilities: `ogc/ObsGridLayer`.
- Not supported by the server: wind direction (needs u/v gridding), precipitation (needs a
  wet/dry treatment), categorical parameters, cross-parameter constraints (Td ≤ T).

So "enabling gridding" in Slayer is two things: **using** gridded producers in products, and
**choosing the gridding settings** of a parameter. The first plan kept the settings in wms.conf;
this revision moves them into the layer configuration repository (§1).

## 1. Where the settings live: the layer configuration repository

**Revision 2026-11-20:** the settings that define a gridding (source, times, parameters,
methods, limits, background) move out of wms.conf into the layer configuration repository,
as one JSON file per gridded producer at the top level:

```
wms-conf/
  gridding/
    obs_europe.json          # producer "obs_europe", optionally with named variants (§1.5)
  resources/gridding/        # shared parameter presets, included with "json:" references
    temperature.json
    humidity.json
  wms/  dali/  csection/
```

```json
{
  "title": "Gridded European SYNOP observations",
  "area": "europe",
  "source": "observations",
  "producer": "opendata",
  "timestep": 60, "delay": 10, "history": 1440, "time_tolerance": 0,
  "parameters": [
    { "name": "Temperature", "source": "TA_PT1H_AVG" },
    { "name": "Humidity", "source": "RH_PT1H_AVG", "method": "terrain",
      "prior_lapse_rate": 0, "qc_threshold": 15, "lolimit": 0, "hilimit": 100 },
    { "name": "Pressure", "source": "PSEA", "method": "barnes",
      "residual_sigmas": [80], "qc_threshold": 8 }
  ]
}
```

The names and meanings of the settings stay exactly as in `docs/gridding.md`.

### 1.1 Why

- **No restart to compare methods.** The plugin already reads product JSON through
  `Spine::JsonCache`, which checks the file's modification time on every request. Gridding
  files read the same way take effect on the next request: edit, save, and the preview
  redraws. Comparing methods means two variants of the file (§1.5). Today any
  change, even a `qc_threshold`, needs a smartmetd restart (the `Gridder` is built once in
  `Plugin::init`).
- **The method is a product decision.** Meteorologists choose isoband levels and colours in
  this repository already. The gridding settings are the same kind of knowledge and are
  reviewed the same way (branch, PR, merge, Jenkins rsync). The Jenkinsfile rsyncs the whole
  checkout (`./`), so `gridding/` is deployed with no change to the deployment.
- **It removes the visibility problem of the first plan.** Slayer users never need to see
  wms.conf, and no `.slayer.json` catalogue is needed: the files themselves are the
  catalogue.

### 1.2 What stays in wms.conf

Things that are server resources, server file paths, or expensive to set up:

```
gridding:
{
	directory = "/smartmet/share/wms-conf/gridding";   # new; the managed preview sets it
	cache_size = 50; threads = 0; max_concurrent = 10; observation_cache_seconds = 10;

	# new: named areas the JSON files refer to with "area"
	areas:
	{
		europe:
		{
			dem = "/smartmet/share/gridding/europe_3035_2500.tif";
			tpi_sigma = 10.0;
			sea_fraction = "/smartmet/share/gridding/europe_3035_2500_sea.tif";
			sea_sigma = 10.0;
			station_elevations = "/smartmet/share/gridding/stations.csv";
			elevation_stationtype = "foreign";
		};
	};

	# new: protection against expensive definitions
	max_parameters = 20;
	allowed_sources = ["opendata", "foreign", "synop_qd"];   # optional
};
```

- Reading the terrain and smoothing it, and averaging a sea fraction raster onto the grid,
  take 0.1 s to several seconds, so areas are set up once at startup (as now). A new DEM
  still needs a restart, which is rare.
- `tpi_sigma` and `sea_sigma` affect the result. They stay with the area, because they are
  part of the precomputed terrain. If they need tuning without restarts, the area can cache
  smoothings per sigma lazily (a later option).
- Station elevations are a server file, so they belong to the area (or to the source).
- The existing `producers` group in wms.conf keeps working, so current installations are not
  broken. A name defined in both places is a startup error.

### 1.3 What changes in the WMS plugin

| Change | Where | Notes |
|---|---|---|
| Read gridded producer definitions from `<directory>/<name>.json` through the plugin's `JsonCache`, including `json:` references (so presets can be shared) | `gridding/Config`, `Gridder::producer()` | Parsed definitions cached by file mtime + content hash; held as `shared_ptr<const ProducerConfig>` snapshots so a request in progress keeps its version |
| Parse JSON with the same validation as `Config.cpp` | `gridding/Config.cpp` | Refactor the parser onto a small reader interface with libconfig and JSON implementations; keep the error messages |
| **Cache key includes the definition** | `Gridder::dataHash` | Today it hashes producer name, time, area, observations and backgrounds, but not the parameter options. That is safe only while the options cannot change. Hash the *resolved* variant settings instead of the name, so `obs_europe` and `obs_europe@terrain` (when `terrain` is the default) share one cache entry. Key the observation reads (`itsRecentReads`) by source + station type, not the producer name, so all variants share one read |
| `hasProducer` / `producers()` from the directory | `Gridder`, `State::isObsGrid` | A directory listing cached for a few seconds. `hasProducer` splits off an `@variant` suffix first. A name that is also a querydata producer is an error in the definition, reported per request |
| Variants (§1.5) | `gridding/Config`, `Gridder` | Parse `variants` and `default`, merge the overrides, validate the naming rules; an unknown variant is a request error naming the file and the variants it has |
| Invalid definitions fail the request, not the server | `State` | The error message names the file and the setting, which is what Slayer's preview shows |
| Capabilities pick up new and removed files | `ogc/ObsGridLayer` | They already rebuild every `update_interval` (15 s) |
| Areas by name | `gridding/Area`, `Config` | Built at startup from `areas`. Unknown `area` → request error |
| Limits | `Config` | `max_parameters`, optional `allowed_sources`; `max_concurrent` already limits CPU |
| Docs and tests | `docs/gridding.md`, `test/` | Tests that edit a definition between requests and check that the output changes |

Estimate: 2–3 days, on top of the current master.

### 1.4 Consequences to be aware of

- **CPU is now driven by the repository.** Every definition × time × change costs a gridding
  (about 0.5 s for 2.5 km Europe on 8 threads; a 24-frame animation is 12 s of CPU). Editing a
  file evicts nothing but makes the old entries useless, so the cache churns while someone is
  tuning. `max_concurrent`, `cache_size` and the area limits keep this bounded. Production
  only sees merged definitions.
- **Sharing still works.** One file = one producer = one grid per time shared by all tiles and
  products. Two products using the same producer still grid once.
- **Variants cost only when used.** Gridding happens per request, so a variant that no product
  uses and no client requests costs nothing. A variant that is displayed costs a full gridding
  per time, like any producer.
- **Not inline in layers.** Settings inside individual layers were considered and rejected:
  every product would grid on its own, and tiles of different products would disagree.
- **Per-customer directories** (`customers/<c>/gridding/`) are possible later; start global,
  like the `resources` fallback.

### 1.5 Variants

Variants are allowed on the main branch, so that methods can be compared on production data
for as long as needed, and a change of method is a reviewed one-line change.

**One variant (the normal case):** the file is as in the example above. It has no `variants`
and no `default`, and only the bare producer name `obs_europe` refers to it.

**Two or more variants:** every variant has a name, and `default` names the one that the bare
producer name means. A variant overrides the shared settings; it is not a full copy:

```json
{
  "title": "Gridded European SYNOP observations",
  "area": "europe",
  "source": "observations",
  "producer": "opendata",
  "timestep": 60, "delay": 10, "history": 1440,
  "parameters": [
    { "name": "Temperature", "source": "TA_PT1H_AVG" },
    { "name": "Humidity", "source": "RH_PT1H_AVG",
      "prior_lapse_rate": 0, "qc_threshold": 15, "lolimit": 0, "hilimit": 100 }
  ],
  "default": "terrain",
  "variants": [
    { "name": "terrain" },
    { "name": "barnes",
      "parameters": { "Humidity": { "method": "barnes" } } },
    { "name": "ifs",
      "title": "Corrected ECMWF forecast",
      "parameters": { "Temperature": { "background": { "producer": "ecmwf_europe" } } } }
  ]
}
```

**Selecting a variant** in a layer: `"producer": "obs_europe@barnes"`; the bare
`"producer": "obs_europe"` means the default. The separator is `@` because `:` is taken:
`Layer.cpp` splits `producer` on `:` into a producer and a grid geometry ID (`ECMWF:1093`),
so `obs_europe:barnes` would fail. No producer name in wms-conf uses `@` (only letters,
digits, `_` and `-`). The suffix needs no new layer setting and works in isoband, isoline and
isolabel layers alike, and in a request that overrides the layer's producer.

**Rules** (enforced by the plugin, linted by Slayer):

1. With `variants`, every variant has a `name` matching `[A-Za-z0-9_-]+`; names are unique.
2. With two or more variants, `default` is required and names one of them. It is explicit, not
   "the first one", so that reordering the list never changes what the products show, and
   adopting another method is a visible one-line change: `"default": "barnes"`.
3. A single entry in `variants` is allowed (named, as preparation for a second); `default` may
   then be omitted.
4. A variant may override `title`, `area` and, per parameter by name, any parameter setting
   including `background`. It may not change `source`, `producer` or the times, so that all
   variants grid the same observations at the same times (one shared observation read) and
   compare like with like. It may not add or remove parameters: a product that works with one
   variant works with all.
5. `obs_europe@x` for an unknown `x` is a request error listing the variants of the file. So
   is `@x` on a file without variants, except `@<default>`.

**Capabilities.** Products are the WMS layers, so a product using `obs_europe@barnes` gets
its bounding box and times from that variant. Unused variants do not appear anywhere.

## 2. Parameter knowledge (the advisor's content)

### 2.1 When terrain and other help information pay off

| Help | Use when | Do not use when |
|---|---|---|
| **Height** (`terrain` method) | The quantity changes systematically with height: temperatures, dew point, humidity, wind speed (exposure), snow depth, long precipitation sums | The quantity is already reduced to a reference level (MSL pressure) or has no height signal (cloud cover, radiation), or it is sea-only |
| `prior_lapse_rate` | −6.5 K/km for air temperatures only. ~−2 K/km is physically right for dew point (to be cross-validated). 0 for everything else, so the slope comes from the data alone | Never −6.5 for non-temperatures: away from stations it imposes a temperature lapse rate on the field |
| **TPI** (topographic position) | Valley cold pools and inversions (Tmin, night/winter T), exposed summits (wind) | — (comes with `terrain`) |
| **Height-aware residuals** (`oi_sigma_h`, `bilateral_sigma_h`) | Valley and summit stations must not correct each other: T, Td, RH (500 m), wind (300 m) | 0 for smooth fields (`barnes` sets 0) |
| **Sea fraction** | Coastal contrasts: T, Td, RH (−1.3…1.5 % RMSE), wind (−3.1 %; −5…9 % at coasts) | Pressure, precipitation, cloud cover. Lakes are not sea: including them made results worse |
| **Background** (forecast) | Sparse networks and seas: T, Td, RH, wind, MSL pressure (a deep low over the sea). Validated for T: 1.62 → 1.46 K. Latest short forecast, never an analysis that already assimilated the same stations | Precipitation (model and gauges disagree on placement; needs its own method) |
| Larger scales (`local_sigma`, `oi_scales`) | Sparse networks (Africa, seas): scale up so that a local fit has stations behind it | Dense networks: the defaults were tuned on ~2800 European stations |

### 2.2 Per parameter

Status: **validated** = cross-validated on 85 European cases; **recommended** = follows from
the method but not cross-validated; **caution** = works but misleading in places;
**unsupported** = Slayer should refuse or warn.

| Parameter (newbase) | Status | method | prior_lapse_rate | Limits | qc_threshold | Other |
|---|---|---|---|---|---|---|
| Temperature | validated, 1.57 K | terrain | −6.5 | — | 6 K | sea fraction; background recommended |
| MaximumTemperature / MinimumTemperature | recommended | terrain | −6.5 | — | 6–8 K | TPI matters most for Tmin (cold pools) |
| DewPoint | recommended | terrain | −2 (test vs −6.5 and 0) | — (Td ≤ T not enforced) | 6–8 K | sea fraction |
| Humidity (RH %) | validated, 8.6 % | terrain | 0 | 0 … 100 | 15 % | small thresholds reject correct saturated stations |
| WindSpeedMS (mean) | validated, 1.70 m/s | terrain | 0 | ≥ 0 | 5 m/s | `oi_sigma_h = 300; oi_error_ratio = 0.7;` sea fraction |
| WindGust | recommended | terrain | 0 | ≥ 0 | 8 m/s | as wind speed; gusts are noisier, consider `oi_error_ratio` ≥ 0.7 |
| WindDirection | **unsupported** | — | — | — | — | needs u/v gridding (not in the server); gridding degrees averages 350° and 10° to 180° |
| Pressure (MSL) | validated in tests | barnes | — | (sanity only) | 8 hPa | `residual_sigmas = [80]`; background recommended over seas |
| Station-level pressure | **unsupported** | — | — | — | — | dominated by height; grid MSL pressure instead |
| Precipitation1h/12h/24h | **caution** (server lacks a wet/dry method) | barnes | 0 | ≥ 0 | large or `qc = false` (heavy showers are real) | shorter scales; spreads drizzle over dry areas — radar is the better source for maps. Long sums (24 h, monthly): `terrain` with prior 0 catches orographic enhancement |
| SnowDepth | recommended | terrain | 0 | ≥ 0 | ~20 cm | no sea fraction; the limit handles the snow line |
| TotalCloudCover / LowCloudCover | caution | barnes | — | 0 … 100 (%) or 0 … 8 (oktas): **match the source unit** | 30 % / 2 oktas | point observations represent the field poorly; satellite is better |
| Visibility | caution | barnes | 0 | ≥ 0 (≤ the sensor maximum, e.g. 50 000 m) | off or large | highly local and skewed; indicative only |
| Radiation (global) | caution | barnes | 0 | ≥ 0 | large | depends on sun elevation; satellite is better |
| SunshineDuration | caution | barnes | 0 | 0 … 60 min/h (or the accumulation period) | large | |
| Friction, fractions, probabilities | recommended | barnes, or terrain with prior 0 if a height signal is expected | 0 | 0 … 1 | per unit | |
| Present weather, weather symbol, precipitation form, cloud type | **unsupported** | — | — | — | — | categorical; show as symbols from the point data instead |
| Road and soil temperatures, road condition | **unsupported** | — | — | — | — | represent the road or the spot, not the area |
| Sea temperature, wave height | caution | barnes | 0 | wave height ≥ 0 | — | sea-only: the DEM is 0 everywhere, so terrain gives nothing; no sea fraction |

Limit rules the advisor and the lint share:

- **Nonnegative** (`lolimit = 0`): wind speed, gusts, precipitation, snow depth, visibility,
  radiation, sunshine duration, cloud base, wave height.
- **0 … 100**: relative humidity, cloud cover in %, probabilities in %.
- **0 … 1**: friction, fractions, probabilities as fractions.
- **0 … 8**: cloud cover in oktas. **0 … 60**: hourly sunshine minutes.
- Limits are in the unit of the gridded parameter as delivered by the source; the advisor asks
  for the unit when the name does not fix it (cloud cover, probabilities).
- With limits, `qc_threshold` must be in the parameter's own units; the default 6 is for
  kelvins. The advisor always proposes one.

The source names map to newbase names through aliases in the table (e.g. FMI `TA_PT1H_AVG` →
Temperature, `TD_*` → DewPoint, `RH_*` → Humidity, `WS_*` → WindSpeedMS, `WG_*` → WindGust,
`PSEA` → Pressure, `PRA_*`/`R_*` → precipitation, `SNOW_AWS` → SnowDepth, `VIS_*` →
Visibility, `N_MAN` → TotalCloudCover, `WD_*`/`WAWA*` → unsupported).

## 3. Slayer work

With the definitions in the checkout, most of this is existing Slayer machinery applied to a
new kind of file.

### Phase A — schema and knowledge (`packages/core`)

1. `schema/gridding.json`: the definition schema, generated from the WMS plugin's
   `docs/gridding.md` tables the same way `layers.json` is generated from the reference
   (types, defaults, docs for hovers and completion).
2. `gridding/knowledge.json` + `knowledge.ts`: the parameter profiles of §2 (aliases, status,
   recommended settings, limits by unit, reasons). It lives in the WMS plugin repository and is
   regenerated into Slayer, so the plugin docs and Slayer agree.
3. `advise(name, {unit?, network?, background?})` → `{status, settings, reasons[]}`.
4. `validateGridding(doc)`: the plugin's own checks (methods, positive km,
   `lolimit < hilimit`, `background.weight` in (0,1]) plus the advice rules of §2 (−6.5 prior on
   a non-temperature, a limited quantity without limits, the default `qc_threshold` with limits,
   sea fraction on pressure, unsupported parameters).
5. Vitest tests per profile and per rule.

### Phase B — gridding files as first-class checkout content

1. Include `gridding/` and `resources/gridding/` in the checkout index, the tree and search.
   `json:` references resolve as for products, so presets are tracked by the existing
   usage/dependents features.
2. Edit with the existing byte-preserving JSON editing, schema hovers and completion, and lint
   (Phase A rules as lint findings).
3. Gridded producers come from the files: producer completion in layers, marked as gridded,
   with parameter completion limited to the parameters of the file.
4. Product lint:
   - `gridded-parameter-unknown`: the layer's parameter is not in the producer's file.
   - `gridded-layer-type`: a gridded producer in a layer other than isoband, isoline or
     isolabel.
   - `gridded-range`: isoband/isoline levels outside the parameter's limits (dead levels).
   - `gridded-unsupported-parameter`: wind direction, categorical parameters.
   - `gridded-smoother`: a `smoother` on already smooth gridded data (info).
   - `gridded-producer-name-clash`: a file name that is also a querydata producer in the
     server's capabilities.
   - `gridded-variant-unknown`: `obs_europe@x` where the file has no variant `x`.
   - Gridding file lint: the variant rules of §1.5 (names, unique, `default` required and
     existing, no `source`/`producer`/times or new parameters in a variant).
5. Variant references: `producer@variant` takes part in usage/dependents and search, so
   "where is `obs_europe@barnes` used" works. Renaming a variant is offered as a rename across
   the products; deleting one that products use is blocked with the list of products.
6. Changing `default`: the commit step lists the products that use the bare producer name,
   since their output changes, and the PR description includes the list.
7. "New gridded producer": creates `gridding/<name>.json` from the advisor (Phase C).
   "New product from gridded observations": isoband + isoline + isolabel with a colour scale
   whose ends are the parameter's limits.
8. Git: gridding files go through the same branch → commit → PR flow.

### Phase C — the gridding advisor

A panel on a gridding file and on "Add parameter...":

1. Pick a source parameter (newbase name or a source name; aliases resolve), the unit if
   ambiguous, dense or sparse network, and whether a forecast background exists.
2. Shows the status (validated / recommended / caution / unsupported) and the reasons of §2: which
   help (height, TPI, sea fraction, background) is used and why, and the limits.
3. Writes the parameter entry into the file (an edit operation like any other), or inserts a
   `json:resources/gridding/<preset>.json` reference to a shared preset.
4. For unsupported parameters it explains the alternative (u/v wind, radar, symbols) and
   writes nothing.

### Phase D — comparing methods in the preview (no restarts)

1. Save → next preview request uses the new settings (the plugin's mtime check). Slayer's file
   watcher already re-renders the preview on save.
2. **Add variant:** on a file without variants, Slayer asks for a name for the current
   settings (e.g. `terrain`), makes it the `default` and adds a second, named variant with
   the change. Production output is unchanged until someone edits `default`. On a file with
   variants it adds one more; the advisor can fill the override.
3. **Compare with a Dali comparison product.** Dali draws several views into one image, each
   view with its own layers, so a comparison needs no new preview machinery and no server
   change:
   - Slayer generates a temporary Dali product: one view per compared variant, side by side
     (`attributes.transform` translates each view, product `width` is the sum), each view a
     copy of the layers of the product being edited, fully resolved, with every producer of
     the gridding file replaced by `obs_europe@<variant>`. A title tag over each view names
     the variant. All views share the product's projection, so the panels line up.
   - The source product may be WMS or Dali. For a multi-view Dali product, the comparison
     uses the view the user is looking at.
   - The file is written like the existing root-check probe (`rootcheck.ts`): into
     `dali/customers/<customer>/products/` under a probe file name (`isProbeFilename`), so the
     tree, the index, the file watcher and git status never show it, and it is deleted when
     the comparison closes (and at startup, if left behind). The preview requests it as an
     ordinary Dali product at the chosen time. Any server that reads the checkout can draw
     it: the managed one or the user's own.
   - Saving the gridding file or the product regenerates the comparison, so editing a variant
     redraws its panel on the next request. The variants share one observation read, and an
     unchanged variant comes from the cache.
   - Optional third panel: the difference a − b, as soon as the plugin can contour a
     difference of two producers. Until then, aligned panels are the comparison.
   - The same mechanism compares any two versions of a layer setting, not only gridding
     variants: for example two smoother settings (see the note on smoothing in §3). This
     makes it a general Slayer feature, "Compare...", with gridding as the first use.
   - Limits: at most 4 panels; a product whose layers depend on WMS-only features (styles,
     variants, legend layers) is compared after its WMS style/variant has been resolved,
     which `core` already does for the preview's `cnf` stages.
4. **Adopt:** sets `default` to the chosen variant. Unused variants may stay in the file; the
   lint marks variants that no product uses as info, not as an error.
5. Cost hint: the preview status shows the gridding time the server reports (cache stats),
   so a slow definition (many parameters, fine area) is visible while tuning.
6. Managed preview: `wms.conf.in` gets a `gridding` group with `directory = "@CONF@/gridding"`
   and a test area (the 20 km Europe DEM from the WMS test tree, copied into
   `packages/server/smartmetd/gridding/`). The managed server runs with
   `observation_disabled = true`, so out of the box it grids the SYNOP point querydata of
   smartmet-test-data; real observations need `--smartmet-engines <dir>` or the user's own
   server. The user's own server needs the new plugin and a `gridding.directory` pointing at
   the checkout, which the preview check (`rootcheck.ts`) verifies like the WMS root.
7. Errors: a request error naming a gridding file links to that file and setting in Slayer.
   "Unknown producer" for a name with a file means the server has no `gridding.directory`, or
   it points at another checkout; say so.
8. Area names: Slayer offers the areas the server reports (an `area` that is not known
   fails visibly in the preview); a listing of areas in capabilities or a small endpoint
   would allow completion.

### Note on smoothing

Gridded fields are smooth already, so the grid `smoother` is rarely useful for them (the
`gridded-smoother` lint). Cell subdivision (`subdivide`) and the contour filter (`filter`)
still matter when the grid cells are large on screen. Slayer support for all three stages
(nested schemas for `Smoother`, `Isofilter` and `Sampling`, value checks, a smoothing panel)
is a separate piece of work that the comparison product above serves as well.

### Phase E — server gaps that limit the advice (separate tickets)

- gis/WMS: u/v wind gridding with direction and speed derived; a precipitation method
  (wet/dry indicator × amount, possibly a transformed amount — the gis docs rejected
  transforms for RH and wind); Td ≤ T consistency (grid dew point depression with
  `lolimit = 0`, or clamp after both are gridded).
- smartmet-config-check: the new `gridding` server settings (`directory`, `areas`, limits).

## 4. Order and size

| Step | Depends on | Estimate |
|---|---|---|
| WMS plugin: definitions from the directory and variants (§1.3, §1.5) | — | 3–4 days |
| A schema + knowledge + validation | — (can start in parallel) | 1–2 days |
| B files in the checkout, variant references, product lint, templates | A | 2–3 days |
| C advisor | A | 1–2 days |
| D Dali comparison product, managed preview | WMS change, B | 2 days |
| E server gaps | — | separate tickets |

## 5. Open questions

1. Directory name and scope: `wms-conf/gridding/` (shared by WMS and Dali) as proposed, or
   per customer later?
2. Dew point prior: cross-validate −2 vs −6.5 vs 0 K/km with `obs-gridding` before the
   advisor recommends one (the WMS docs example currently uses the −6.5 default).
3. Should precipitation be offered at all before the server has a wet/dry method, or only
   with a "caution" banner?
4. Which areas (Europe, Africa...) get production DEMs; the "sparse network" scales should be
   tuned on the first sparse area.
