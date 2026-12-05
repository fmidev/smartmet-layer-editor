# WMS preview: Display mode (a slippy map with backgrounds and foregrounds)

**Intent.** The WMS preview should let one see a layer the way a display application such as leaflet-fmi shows
it: a smoothly panned and zoomed map, time animation, and map context (a background under the layer, borders and
place names over it). Scope: WMS layers only; Dali and press products keep their preview as it is.

**Approaches.**
- (A) A Leaflet map in EPSG:3857 with the edited layer as 512 px tiles, each tile an ordinary preview GetMap of
  the product through `/api/preview/map`, and the background and foreground as tiled GetMaps of other layers of
  the same server through a new proxy route — **chosen**: it is what FMI's display applications (leaflet-fmi)
  do, pans and zooms without waiting for a whole new image, and reuses the preview routes, so unsaved-to-server
  issues, errors and the server selection behave as in the Image view.
- (B) Composite single images: keep today's one-image map and request the background and foreground as images of
  the same box, stacked — rejected: it still re-renders the whole view on every pan or zoom, so it does not show
  how the layer behaves in a slippy map (tile edges, label placement per tile, zoom-dependent drawing).
- (C) MapLibre GL — rejected: heavy (WebGL, a style document), and not what FMI's display applications use for
  WMS.

**Design (approved 2026-12-05).**
1. The WMS preview (PreviewPanel, root `wms` only) gets a mode switch **Image | Display**. Image is today's view,
   unchanged (values, before/after, compare, zoom levels). Display is a Leaflet map (the `leaflet` package, an
   exact pinned version, its CSS bundled by the existing Vite build), EPSG:3857, its first view the layer's own
   area: the same default box the Image view draws (capabilities, else the product's projection, else Europe),
   now also given by `/api/preview/options` as `area`.
2. The edited layer is tiled: 512 px transparent tiles, each an ordinary preview GetMap of the product for that
   tile's EPSG:3857 box through `/api/preview/map` (bbox, width, height, time, style, elevation and variant as
   the Image view sends them), so what the server renders from the checkout shows as in the Image view. Tiles are
   fetched with the session token (`fetch`, not `<img src>`) and shown through blob: URLs; the answers are
   `no-store`; a refresh (Reload, a save, the server's state) renders the tiles again with a new refresh counter
   `v`, behind the frame shown, which stays until the new frame has arrived (the map never goes blank). Tile
   layers are bounded by the EPSG:3857 world and the map by `maxBounds`, so no tile outside the world is asked.
3. Animation: the preview's existing time selector and ‹ ▶ › controls drive the map's time. The next two times are
   preloaded as hidden tile layers and swapped in when loaded (like Leaflet TimeDimension's buffering, without the
   plugin); a new time is shown once its tiles have arrived, the previous one staying until then. Playback steps
   on only once the current frame has loaded, as it does for the image (`PLAY_MS`).
4. Background (under the layer) and foreground (over it) pickers list the previewing server's layers:
   - `GET /api/preview/basemaps` answers the candidates: the server's OpenStreetMap basemap styles
     (`basemap:osm:<style>` with `basemap:osm-labels:<style>`, found with a `namespace=basemap` GetCapabilities as
     leaflet-fmi does), and all the server's layers (from the GetCapabilities the preview already fetches and
     caches) for free choice.
   - `GET /api/preview/basemap?layer=&style=&bbox=&width=&height=&time=` answers a plain transparent PNG GetMap of
     that server layer in EPSG:3857, proxied like the other preview routes (same server selection, errors as
     PreviewErrorDto). Only layers in those listings are accepted, and only their listed styles (no open proxy).
   - Defaults: background `basemap:osm:<first style>` and foreground `basemap:osm-labels:<same style>` when the
     server has them, otherwise none.
   - Any server layer can be chosen (e.g. Natural Earth land or borders; the local test server has no OSM).
   - The background and foreground do not depend on the edit: only Reload and the server's state render them
     again (the old layer stays until the new one has loaded). A layer with a time dimension follows the map's
     time; the server sends a time only when the layer lists it. A tile is checked against the last listing
     while an expired one is asked again.
5. Opacity sliders for the background, the layer and the foreground. Opacity 0 removes that layer from the map
   (no requests).
6. The mode, background, foreground and opacities are kept per server in the browser (localStorage, every access
   wrapped in try/catch; without storage the defaults apply). A kept layer that the server no longer lists falls
   back to the default.
7. Not now: blend modes, particle overlays, feature info in Display mode, Dali and press products.
8. A help topic for the Display mode; the controls have labels and titles as elsewhere in the preview.

**Left to the builder.** The panes (background 200, layer 300, foreground 350, as leaflet-fmi stacks them), the
tile box arithmetic (`preview/display.ts`, unit-tested), and the test hooks.
