# Slayer user guide

Short walk-throughs of everyday tasks, with pictures. Installing, options and the full feature list are in the
[README](../README.md); press `?` in Slayer for help on the view you are in.

The pictures were taken with the WMS plugin's test configuration (`test/wms` and `test/dali` of
smartmet-plugin-wms), a SmartMet Server started by Slayer (`--managed-smartmet`) and its test data, in a
1920 × 1080 window. For the Display mode two Natural Earth layers were added as background and foreground (see
[Display mode](#watch-the-layer-as-a-display-shows-it)).

- [Find a product](#find-a-product)
- [Read a product](#read-a-product)
- [Edit the product file](#edit-the-product-file)
- [Preview the map and ask the values](#preview-the-map-and-ask-the-values)
- [Watch the layer as a display shows it](#watch-the-layer-as-a-display-shows-it)
- [Check what GetCapabilities advertises](#check-what-getcapabilities-advertises)
- [Get help](#get-help)
- [More](#more)

## Find a product

The tree on the left lists the WMS and Dali roots, their customers and products; a number after a product is
its count of errors and warnings. Type in the search box to find products by path, layer name, qid, parameter
or producer, and files by name. ↑ and ↓ move through the hits, Enter opens one.

![The search box with the hits for "precipitation" above the file tree](screenshots/search.png)

## Read a product

Open a product to see it **Resolved**: as the server reads it, with includes and `ref:` references filled in.
The outline next to the text lists the views and layers; click a layer to go to it in the text, or its
**settings** to edit it as a form. Hovering a value shows the file and line it comes from, with a link there.
Under the text are the product's issues, each linked to the file and line.

The preview on the right shows the map and the legend rendered by your SmartMet Server.

![A WMS product: the outline, the resolved text, its issues and the map with its legend](screenshots/product-resolved.png)

## Edit the product file

**Raw** shows the product file itself. Edit it and save with Ctrl/Cmd-S: only the bytes that changed are
written, and the map is rendered again. The `json:` and `css` references in the raw text are what Resolved fills
in. Every save can be undone and redone from the status bar, across all files.

![The raw product file with its json: and css references](screenshots/product-raw.png)

Colour scales, styles, variants and layer actions have their own editors: see the [README](../README.md#screenshots).

## Preview the map and ask the values

In **Image** mode the preview is one map image of the product's area. Choose the time (‹ ▶ › step and play
through the times), the style, PNG or SVG and the size; drag the map to pan and use the mouse wheel or + and − to
zoom (the product file is not changed). **Before** shows the first image of the session, to compare with your
edits.

Press **Values** and click the map: the server's GetFeatureInfo answer at that point is shown under the
legend, and a red dot marks the point. **Over time** shows the same point at the following times. Press Values
again to go back to selecting layers by clicking the map.

![The Image mode with the values at a clicked point](screenshots/preview-values.png)

## Watch the layer as a display shows it

**Display** shows a WMS layer the way a display application (for example leaflet-fmi) does: a Leaflet map you
can pan and zoom, the layer drawn in 512 px tiles rendered by the server, with a background under it and a
foreground over it. ▶ plays through the times; the next two times are loaded in advance, and a time is shown
once all its tiles have arrived. Each of background, layer and foreground has an opacity slider (0 takes it off
the map). The choices are kept per server in the browser. **Reset view** goes back to the layer's own area.

Every tile is its own GetMap request, so anything the product draws at a fixed place in the image (a time
stamp, a legend, a logo) repeats in every tile or is cut at a tile edge, as in any tiled display application.
Layers meant for displays should not draw such decorations; the Image view shows the product as one image.

By default the background and foreground are the server's OpenStreetMap basemap and its labels, when the server
has them. Any other layer of the server can be chosen. The picture shows a Natural Earth land layer as the
background and Natural Earth borders as the foreground.

![The Display mode: a temperature layer without decorations between a Natural Earth background and borders, while playing](screenshots/preview-display.png)

A test server without a basemap can be given such layers as two small WMS products in a customer's
`products` directory (the map layers read the `natural_earth` schema of the GIS engine's database, which the
FMI test database has). The background:

```json
{
  "title": "Natural Earth land",
  "projection": {},
  "views": [
    {
      "qid": "v",
      "layers": [
        { "qid": "sea", "tag": "rect", "attributes": { "x": "0", "y": "0", "width": "100%", "height": "100%", "fill": "#cfe3f1" } },
        { "qid": "land", "layer_type": "map", "map": { "schema": "natural_earth", "table": "admin_0_countries" },
          "attributes": { "fill": "#efeadf", "stroke": "none" } }
      ]
    }
  ]
}
```

The foreground is the same map layer with `"lines": true` in `map`, `"fill": "none"` and a stroke, and without
the `rect`.

## Check what GetCapabilities advertises

**Capabilities** shows the layer as the server's GetCapabilities advertises it to clients and catalogues: name,
title, abstract, keywords, area, CRS, the time and other dimensions, and the styles with their legends. Checks
above it point out what clients will miss, such as a missing abstract or old data. The title, abstract and
keywords of the product file can be edited here; the server advertises them about 30 s later.

![The Capabilities tab with its checks, the product's title, abstract and keywords, and the advertised layer](screenshots/preview-capabilities.png)

## Get help

Press `?` (or the **?** button at the bottom right) for help on what you are doing: here, the Display mode.
**Other topics** lists the rest.

![The help for the Display mode](screenshots/help.png)

## More

The [README](../README.md#screenshots) has pictures of the colour scale editor, the shared file dialog, layer
actions, variants, the git panel, the duplication report, refactoring and the problems view.
