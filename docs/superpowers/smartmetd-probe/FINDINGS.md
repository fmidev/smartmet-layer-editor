# Local smartmetd for smartmet-layer-editor: tested recipe (2026-11-09)

Verdict: **works**, with limits that come from the data and the database. smartmetd starts in about 3.5 s
with the WMS and Dali roots pointing at an arbitrary absolute checkout directory. GetCapabilities
works, and so do WMS GetMap (PNG and SVG) and /dali for products whose producer has local test querydata and
whose map layers do not need tables missing from the test database. Most production products fail,
because the machine has no production data (querydata or grid) and the test gis database has no `esri` schema.

All files are in
`<probe-dir>/`
(P below). The probe never wrote to ~/wms-conf or ~/hub. The edit tests ran on a tar copy at `P/conf-copy`. One
untracked directory in ~/wms-conf (`wms/customers/fmi/products/avitestbed/casestudy-limited-use/`) is dated
2026-04-01, so the probe did not create it.

## Command line (tested)

```
LD_PRELOAD=/usr/share/smartmet/engines/grid.so \
  nice smartmetd --configfile P/reactor.conf --port 18080
```

* `LD_PRELOAD` of grid.so is **required** when the grid engine is not configured. The installed
  `/usr/share/smartmet/plugins/wms.so` has one non-lazy undefined engine symbol,
  `typeinfo for SmartMet::Engine::Grid::Engine` (`nm -D --undefined-only wms.so | grep _ZTI`). Without the preload
  the plugin fails to load: `undefined symbol: _ZTIN8SmartMet6Engine4Grid6EngineE`. The only other
  typeinfo symbols are Contour/Geonames/Gis/Querydata, which are loaded anyway. Function symbols are
  resolved lazily (`lazylinking = true` is the default in spine Options.h). The upstream WMS test config does
  the same thing a different way: it loads the grid engine "required for linking to work, not actually used".
  An alternative is to configure the grid engine for real, but that is heavier (redis and so on).
* The **avi engine is required**: `Dali::Plugin::init()` calls `getEngine<Avi::Engine>("Avi")`
  unconditionally (Plugin.cpp:1032, the RPM is not built WITHOUT_AVI). Without it the startup fails with "No Avi engine
  available". It uses the test DB (`avi` database at smartmet-test:5444) and starts without problems.
* `--port` overrides the port. `--configfile` must be absolute, or relative to cwd. All engine and plugin
  `configfile` paths inside reactor.conf are relative to the reactor.conf directory. Plugins and engines
  default to `/usr/share/smartmet/{plugins,engines}/<name>.so` (`-L/--libdir`, or `libfile =`).
* Readiness check: poll `GET /wms?service=WMS&request=GetCapabilities&version=1.3.0` until it returns 200.
  The listener comes up only after the first layer scan.
* Stop: SIGTERM to the recorded PID. It shut down cleanly in 2 s both times.

Measured (load average about 8-10 from other sessions, nice'd):
* Startup to the first 200: **3.5 s** (engines 0.7-0.9 s, then the WMS first scan: "648 layers created from 1164
  product files ... in 2.2 seconds").
* RSS: **0.88 GB** after startup, 0.95-0.97 GB after a few requests. 89 threads.
* Idle CPU with `update_interval = 5`: **9 CPU-s per 30 s (about 0.3 core)**. Every pass re-creates all
  querydata layers ("0 layers reused") and retries the failing DB layers. For an editor, use 15-30 s or measure.

## Config files (all in P)

### reactor.conf
```
quiet       = false;
stacktrace  = true;
lazylinking = true;
accesslogdir = "P/cache";
plugins:
{
  wms: { configfile = "wms.conf"; };
};
engines:
{
  querydata: { configfile = "querydata.conf"; };
  geonames:  { configfile = "geonames.conf"; };
  contour:   { configfile = "contour.conf"; };
  gis:       { configfile = "gis.conf"; };
  avi:       { configfile = "avi.conf"; };   // the installed wms.so requires it
};
```
Not loaded, and not needed: observation, grid (preload only), authentication, osm, satellite. The plugin
logs "No engine 'OSM'/'Satellite' was found" and continues, because both are optional.

### wms.conf
Generated from `~/hub/brainstorm/plugins/wms/test/cnf/wms.conf`, which is about 700 lines; most of it is the
required `wms.get_capabilities.*` / `supported_references` / `regular_attributes` blocks. The full file is
`P/wms.conf`. The diff against the test config:
```
quiet = false;
authenticate = false;                       # else the authentication engine is required
customer = "fmi";                           # default customer
root = "/home/mheiskan/wms-conf/dali";      # Dali root (absolute OK)
templatedir = "/usr/share/smartmet/wms";    # .c2t templates from the plugin RPM (this is the default)
observation_disabled = true;
gridengine_disabled = true;
cache: { directory = "P/cache"; filesystem_bytes = 0; };   # default /var/smartmet/imagecache
# removed: openapi { swagger_ui_dir }, gridding { ... } (test-only relative paths)
wms: {
   root = "/home/mheiskan/wms-conf/wms";    # WMS root
   report_metadata_updates = true;
   get_capabilities: { disable_updates = false; update_interval = 5; expiration_time = 60; ... }
   ...
}
```
### Engine configs
* querydata.conf: the test one, with the producer list limited to the stanzas that point at
  `/usr/share/smartmet/test/data/...` (pal_skandinavia, ecmwf_maailma_pinta, ecmwf_eurooppa_pinta,
  ecmwf_maailma_piste, ecmwf_skandinavia_painepinta, hirwind, gfs, ground, climate_tmax, tutka_suomi_rr,
  wafs, lot, grassfire, forestfire, synop, roadcondition, hirlam). The radar scratch_directory points at P/cache.
* geonames.conf: copied from the test config. It has **`mock = true`**, so no database is needed. demdir/landcoverdir
  point at /usr/share/smartmet/test/data/gis/rasters.
* gis.conf: copied, with `crsDefinitionDir` made absolute (`P/gis`, the 11 `*.conf` CRS files copied from
  test/cnf/gis). The postgis settings use smartmet-test:5444 (`gis`, `icemap2storage_ro` databases).
* contour.conf, avi.conf: copied unchanged.
* `smartmet-test` resolves to 127.0.1.1 in /etc/hosts, and the smartmet-test-db service listens on 5444.

## Q1: how the roots are used (plugin source)

wms/Config.cpp (Dali::Config) reads the required `root` (Dali) and `wms.root` (WMS). Both are used verbatim,
so absolute paths work. `Config::rootDirectory(bool wms)` selects one of them. Relative to the root:
* `<root>/customers/<customer>/products/<path>.json`: the product (Plugin.cpp:1314-1317). The WMS
  scan walks `<wms.root>/customers/*/products/**` recursively, and the layer name is
  `<customer>:<subdirs>:<file>` (wms/Config.cpp:1098-1150).
* `<root>/customers/<customer>/layers/`: base dir for `json:` includes in products (Spine::JSON::preprocess).
* CSS, filters, symbols, markers, patterns, gradients and colormaps are resolved by `resolveFilePath` (Plugin.cpp:1480+). The order is
  `<root>/customers/<c>/<subdir>/<file>`, then `<root><file>` for absolute names, then
  `<root>/resources/layers/<subdir>`, `<root>/resources/<subdir>` and `<root>/resources`. Filters use `resources/filters`.
* WMS legends: `<wms.root>/customers/<c>/legends/templates` (ogc/Layer.cpp:1195).
* Dali catalog: `<root>/customers/*` (DaliCapabilities.cpp:371).
* Templates (.c2t): **from the plugin install**, `templatedir` (default `/usr/share/smartmet/wms`, owned by
  smartmet-plugin-wms). The checkout has none.
* Other paths: `cache.directory` (image cache, default /var/smartmet/imagecache, so set it), `accesslogdir`,
  and the gis `crsDefinitionDir`. Fonts come from fontconfig (220 system fonts). No separate symbol directory exists:
  symbols come from the checkout's `symbols/`.

## Q2: engines
Required: querydata, contour, gis, geonames (getEngine is called unconditionally, and gis/geonames are also
dereferenced), avi (unconditional in the installed build), plus the grid.so typeinfo via preload or a loaded grid engine.
Disabled without problems: observation (`observation_disabled = true`), grid (`gridengine_disabled = true`),
authentication (`authenticate = false`), osm, satellite. Geonames works in mock mode without a DB. Gis uses the
running smartmet-test-db and works, but that database **lacks the tables most products use** (see Q3).

## Q3: data situation
Top producers in `wms/customers/*/products` (occurrences): MEPSMTA 131, ECM_PROB 71, ECGMTA 56,
pal_skandinavia 41, metcoop_probability 38, roadmodel_skandinavia_pinta 37, VIRE 35, ICONMTA 31,
MEPS 29, observations_fmi 28, ecmwf_eurooppa_pinta 25, flash 24, roadmodel_nowcast 22,
harmonie_skandinavia_pinta 22, ecmwf_europe_probability 20, ECG 20, metcoop_fractile 18,
BRIS_PREOP 18, ecmwf_maailma_pinta 17, KWBG 16. In Dali the top producers are ecmwf_eurooppa_pinta 13, ecmwf_eurooppa_fractiles 12,
roadmodel_skandinavia_pinta 9 and pal_skandinavia 9.
* About 485 product files use grid-engine producers (upper-case names such as MEPSMTA). No grid data or
  redis content server exists here.
* Only `/usr/share/smartmet/test/data` (2008-2016 sample sqd) has local data: pal_skandinavia,
  ecmwf_eurooppa_pinta, ecmwf_maailma_pinta and a few others. A timeout-limited `find` over /, maxdepth 5, found
  no other querydata. /smartmet holds only env files and an empty radar dir, and /smartmet/data does not exist.
  The plugin test config mentions no FMI-internal data location: all its paths point at the test data. So there is
  **no realistic data source** on this machine.
* Startup result: 1164 WMS product files gave 648 layers. The 981 "Failed to parse configuration" warnings are
  mostly "Unknown producer config" (metcoop_probability 38, roadmodel_skandinavia_pinta 36,
  observations_fmi 25, harmonie 22, ...). GetCapabilities lists 87 fmi layers, plus ely, mst, weatherapp and others:
  about 106 `<Layer>` elements and 267 names including styles.
* The second blocker is **the database**. The products reference `esri.europe_country_wgs84` (123 times),
  `esri.finland_country_wgs84` (121), `esri.europe_roads_eureffin` (55), `esri.europe_mjwater_eureffin` (45),
  icemap.* (pgname icemap 232) and `public.varoalue`. The test gis DB has natural_earth, mml, gshhg, fminames
  and public.varoalueet, but **no esri schema**. pgname `lakeice` is not configured. Any product with an esri
  background fails, for example "X-Dali-Error: [Runtime error] Failed to read 'esri.europe_country_wgs84' from the database".

## Q4: request results (server on :18080, roots at ~/wms-conf)
| Request | Result |
|---|---|
| `/wms?service=WMS&request=GetCapabilities&version=1.3.0` | 200 text/xml, 489,791 B, 1.4 ms |
| GetMap `fmi:ecmwf:europe:precipitation`, EPSG:3857, bbox 2e6,8e6,3.8e6,11e6, 600x1000, time=2008-08-05T12:00:00Z, image/png | **200 image/png, 28,414 B, 58 ms**, real isobands rendered (P/ecprec.png) |
| same layer, image/svg+xml (second run) | 200, about 10.2 kB |
| GetMap `ely:forecast:t2m` (pal_skandinavia) png/svg, with or without a time | 400 text/xml "Failed to generate product". The log says `Failed to read 'esri.europe_roads_eureffin'` |
| `/dali?customer=monitor&product=monitor-test&type=png&time=200808051200` | **200 image/png, 1,752 B** (text-only product) |
| `/dali?customer=pv&product=raw&type=png&time=200808051200` | 400, empty body, header `X-Dali-Error: ... 'esri.europe_country_wgs84'` |
| `/dali?customer=saa&product=suomi` / `mst/suomi` | 400 (esri.finland_country_wgs84) |

Dali errors arrive only in the `X-Dali-Error` response header, so the tool should surface that header.

## Q5: live edits (second run on :18081 with roots at P/conf-copy; script P/../edit-test.sh, output P/edit-test.out)
* **Dali product JSON edit**: visible after about 10-12 s. Products, CSS and symbols are read through
  `Spine::FileCache` with a 10 s check age (FileCache.h default, not configurable in wms.conf). Each
  request re-validates mtime and size once the check age has expired.
* **CSS edit (resources/layers/isobands/*.css) seen in WMS GetMap**: visible after 9-12 s (same FileCache).
* **WMS product JSON edit seen in GetMap**: visible immediately (0.01 s, measured 3 times).
* **New Dali product file**: works immediately (200 on the first request). No scan is involved.
* **New WMS product file / title edit seen in GetCapabilities**: visible after **about 35 s**. Two things cause the
  delay: the background rescan (`wms.get_capabilities.update_interval`, here 5 s, and `disable_updates`
  must be false), and the **GetCapabilities response cache**, whose TTL is hard-coded at 30 s
  (`kCapabilitiesCacheTtlSeconds`, wms/Handler.cpp:79). The cache key covers only allow-listed parameters
  (language, format, namespace, starttime, ...) and the headers Host, X-Forwarded-Proto and omit-fmi-apikey,
  so random query parameters do not bust it. A GetMap of the new layer works once it is listed (200 SVG).
  No restart is needed, and no admin "rescan" request exists.
* Cost of rescanning: every pass rebuilds all querydata layers (0.3 core idle at 5 s).

## Open problems / recommendations
1. Data: only 2008-era test querydata is available, and grid producers are unavailable. Most of the FMI products will fail
   with "Unknown producer". Options: point querydata.conf at real data (e.g. an NFS mount or rsync from a
   production server), or let the editor map producers onto the test data (aliases in querydata.conf,
   for example `alias = [...]` on pal_skandinavia). Requests need an explicit `time=` inside the data period.
2. The DB has no `esri` schema and no icemap/lakeice tables, so most backgrounds fail. Either point gis.conf (`postgis.gis`
   and `icemap`) at an FMI gis database, or create the esri tables or views in a local PostGIS (not done here, to avoid
   modifying the shared test DB).
3. The `LD_PRELOAD=.../grid.so` trick is needed because of the typeinfo dependency. The workaround is fragile
   if wms.so changes. A clean fix would be in the plugin (a static_pointer_cast, as already done for OSM).
4. The avi engine is mandatory in the installed plugin and needs the avi test DB.
5. GetCapabilities staleness of up to about 35 s cannot be configured lower than 30 s. A per-layer preview should use GetMap
   or /dali, which reflect edits within 0-12 s.
6. Memory is about 1 GB per server, so run one instance per editor session, not one per customer.
