// The help of each editor mode: how the mouse and the keyboard work there. Shown by "?" (the key or the status
// bar button) for the mode in use; the other topics are a menu away.

export interface HelpTopic {
  id: string;
  title: string;
  category: string;
  /** how specific the topic is: when several apply, "?" shows the highest (the latest of equals) */
  level: number;
  intro?: string;
  /** [the keys or the mouse action, what it does] */
  rows: [string, string][];
}

export const HELP_TOPICS: HelpTopic[] = [
  {
    id: "general", title: "Slayer", category: "General", level: 0,
    rows: [
      ["?", "This help for what you are doing (not while typing in a field)"],
      ["Esc", "Closes the help"],
      ["Search box: ↑ ↓, Enter", "Moves through the hits, opens one"],
      ["File tree: Enter or Space", "Opens or closes a folder"],
      ["Undo, Redo (status bar)", "Undoes or redoes the last saved change, whichever view made it"],
      ["« and »", "Hide and show the file column (left) and the preview column (right)"],
      ["Drag a column border", "Resizes the columns"],
      ["Value fields: Enter or leaving the field", "Applies the value; in setting fields, empty removes the setting"],
    ],
  },
  {
    id: "product-text", title: "Resolved and raw text", category: "Product", level: 1,
    intro: "Resolved shows the product as the server reads it, includes and references filled in; Raw shows the file itself.",
    rows: [
      ["Resolved, Raw, Styles, Variants, Press, Customise", "Switch the view of the product"],
      ["Click a layer in the outline", "Shows the layer in the text"],
      ["Ctrl- or Shift-click in the outline", "Opens the layer's source file as a link (e.g. in a new tab)"],
      ["Hover the resolved text", "Shows which file and line the value comes from, with a link"],
      ["Ctrl-S", "Saves the edited text (where the text can be edited)"],
      ["Ctrl-Z, Ctrl-Shift-Z", "Undo and redo in the editor before saving"],
    ],
  },
  {
    id: "product-styles", title: "Styles", category: "Product", level: 1,
    rows: [
      ["Preview", "Shows the style in the preview column; again turns it off"],
      ["Edit", "Opens the layer of the style override in the text"],
    ],
  },
  {
    id: "product-variants", title: "Variants", category: "Product", level: 1,
    rows: [
      ["Click a row", "Selects the variant: the text and the preview follow it"],
      ["Edit a cell, Enter", "Saves the member; Esc puts the old value back"],
      ["Empty a cell", "Removes the member from the variant"],
    ],
  },
  {
    id: "press-catalogue", title: "Press catalogue", category: "Press", level: 3,
    intro: "Ready-made components made from what the customer has (area presets, symbol sets, the temperature colour scale, the Finland shape, superblocks). A component is inserted as an ordinary group of layers: a copy to edit freely, with no link back to the catalogue.",
    rows: [
      ["Click a card", "Inserts the component after the selected layer (inside the group being edited), else on top of the page, below the layer it follows; the group is selected"],
      ["Filter", "Shows the components whose name or description contains the text"],
      ["Tables", "Kotimaa (ten towns, five days), Eurooppa (ten capitals) and Lomakohteet (ten destinations, three days): a title, the weekdays, a symbol and the day's highest temperature per day, every other row striped. Foreign tables read press_pointforecast; change it in the table's Data"],
      ["Maps", "Suomi (one map), Suomi 4 päivää (2 × 2 small maps with weekdays), a regional map of every area preset inside Finland (the towns inside the area, apart from each other) and Eurooppa: the temperature colours clipped to Finland with its border, symbols and temperatures"],
      ["Painekartta (pressure map)", "Isobars every 5 hPa over the land and borders of the skandinavia (else europe) area preset, and the highs (K) and lows (M) found by method persistence: a centre needs a closed drawn isobar, so its interval is the isobar interval; the letters stay steady from one map of the forecast to the next. Change both intervals together"],
      ["Texts and blocks", "The national forecast text (source suomineito), sunrise and sunset (the sun_times superblock) and the time the forecast was made"],
      ["A greyed card", "The customer lacks what it needs; the card says what (an area preset, a symbol set with a mapping, a superblock)"],
      ["Esc, or a click outside", "Closes the catalogue"],
    ],
  },
  {
    id: "press-canvas", title: "Press canvas", category: "Press", level: 2,
    intro: "The page as the server renders it. Every change is saved to the product file at once; the page is rendered again about 10 s later.",
    rows: [
      ["V, or the Select tool", "A click selects a whole group"],
      ["A, or the Direct tool", "A click selects one layer inside a group, or one station of a point grid"],
      ["Shift-click", "Adds to or removes from the selection"],
      ["Double-click a group", "Enters the group: clicks select its layers"],
      ["Esc", "Leaves the group; outside one, clears the selection"],
      ["Drag", "Moves the selection"],
      ["← → ↑ ↓", "Moves the selection by 1; with Shift by 10"],
      ["Ctrl-G, Shift-Ctrl-G", "Groups the selection; ungroups the selected group"],
      ["Ctrl-D, or Duplicate", "A copy of the selected layer or block beside it (new qids), selected"],
      ["Add layer…", "Adds a text block, time text, image, table, chart, extreme value (the warmest or coldest of the stations, \"{value}\" or \"{place}\") or group: inside the group being edited, else after the selected layer, else on top of the page; it is placed below the layer it follows"],
      ["Catalogue…", "Ready-made tables, maps and texts of the customer: a click inserts one as a group, placed like a new layer, and selects it"],
      ["Add block…", "Adds a weather map (symbols, contours or both) or a superblock of the customer, placed like a new layer; the block is selected and its form shown"],
      ["Add layer… Image", "Asks for the symbol: the customer's symbols an image can show (with a viewBox), with a filter and a preview; double-click or Add image"],
      ["Drag the corner handle", "Resizes a chart, an image (Shift: free proportions) or a text block's wrap width"],
      ["☆ next to a setting", "Shows the setting in the template customiser"],
      ["Fit, 100%, − and +", "Zoom"],
    ],
  },
  {
    id: "press-layers", title: "Press layer list", category: "Press", level: 2,
    rows: [
      ["Click a layer", "Selects it on the page; Shift-click adds it"],
      ["●", "Hides the layer on the page (only in this view, not saved)"],
      ["Lock", "Makes the layer unselectable on the page (not saved)"],
    ],
  },
  {
    id: "press-polygon", title: "Shaped text block", category: "Press", level: 3,
    intro: "The polygon (shape) of the selected text block sets where its lines go; it replaces x, y and width.",
    rows: [
      ["Drag a corner (square)", "Moves the corner"],
      ["Drag an edge's middle dot", "Adds a corner there and moves it"],
      ["Click an edge's middle dot", "Adds a corner in the middle of the edge"],
      ["Alt-click a corner", "Removes it (a shape keeps at least 3 corners)"],
      ["Drag the text block, or ← → ↑ ↓", "Moves the whole polygon"],
      ["Shape the text (in the properties of a text block)", "Turns the text box into a four-corner polygon to start from"],
      ["Font, Size, Bold, Italic, Colour (text block, time text, extreme value, table)", "The font and text colour of the layer; a size is in points (10 = 10px, or 8pt); empty means the default. A text block wraps with this font"],
      ["Data (extreme value)", "The producer whose stations it searches, e.g. observations; empty: the product's data"],
      ["shape in the properties", "The corners as numbers, for exact values"],
    ],
  },
  {
    id: "press-browse", title: "Press products", category: "Press", level: 2,
    intro: "A Dali customer's press products with previews the SmartMet server renders: the latest forecast, or the time you choose. Previews are made as the cards come into view, a few at a time, and kept until the product or the hour changes.",
    rows: [
      ["Customer, Folder, Filter", "Which products are shown; the filter matches the name and the title"],
      ["Time (UTC)", "Render the previews at this time (a local server may only have older test data); now: the latest forecast"],
      ["Render again", "Renders the previews in view again (after a change in a shared file: a partial, a superblock, artwork)"],
      ["Click a card", "Shows the product larger with Open and Clone…"],
      ["Open", "Opens the product in the Press view"],
      ["Clone…", "A demo copy in the same customer with its own title (sharing the original's partials, artwork and superblocks), opened in the Press view; into demos/ when the customer has that folder, never over an existing file"],
    ],
  },
  {
    id: "press-new", title: "New press product", category: "Press", level: 2,
    intro: "Makes a new product file of a Dali customer. A template is one of the customer's press products with a template title or fields; the copy opens in the customiser. A blank page opens in the Press view.",
    rows: [
      ["Customer, Folder, File name", "Where the file goes; an existing file is never overwritten"],
      ["Start from", "A template of the customer, or a blank page"],
      ["Page, Width, Height, Bleed", "The trim size in millimetres and the bleed around it (blank page only)"],
      ["Create, or Enter", "Creates the file and opens it"],
      ["+ New press product in the tree", "Opens this page for that customer"],
    ],
  },
  {
    id: "press-block", title: "Press block", category: "Press", level: 3,
    intro: "A block is one layer in the file that the server draws as many parts: a weather map (contours under symbols and temperatures at towns, either part optional) or a superblock made from a definition of the customer. A click on any part selects the block.",
    rows: [
      ["When: Day, Hour, local time or UTC", "The time the map shows (its at): days from the product day; empty is the product time"],
      ["Drag the block, or ← → ↑ ↓", "Moves it (its x, y)"],
      ["Drag the corner handle", "Resizes a weather map (its width, height)"],
      ["Area, Symbols, Colours", "The customer's area presets, symbol sets with a mapping and isoband scales"],
      ["Contours: Add contours, ×", "Adds or removes a contoured parameter; contours are drawn under the towns, in order"],
      ["Towns: Add towns, Remove towns", "A map with or without symbols and temperatures at towns"],
      ["Mask: everywhere / only inside / only outside", "Clips the contours and the town items of the map to a shape of the customer (the background and the overlay stay whole)"],
      ["only where … below / above", "Draws the contours or the item only where a parameter is below or above a value (e.g. Temperature below 0)"],
      ["Use an item list", "Replaces the Show shortcuts by the same items, so that each item can have its own masks"],
      ["Towns: edit a cell, Enter", "Changes the town; × removes it; the last row adds one"],
      ["Superblock settings", "One field per parameter of the definition; empty means the definition's default"],
      ["All settings", "Every key of the block, as for any layer"],
    ],
  },
  {
    id: "press-table", title: "Press table", category: "Press", level: 3,
    intro: "A table of forecasts: a row per town and a column per day (or the other way round with Times as rows). Every cell definition is drawn in every table cell, at its own dx, dy from the cell's top-left corner.",
    rows: [
      ["Font, Size, Bold, Italic, Colour", "The font and colour of all texts of the table; rules of its stylesheet may override them for some classes"],
      ["Days", "Day offsets from the product day, one column each: 0, 1, 2 (negative for the past)"],
      ["Hour, or An hour per column", "One hour for every column, or a list of hours as long as the days (e.g. days 0, 0, 1 with hours 12, 18, 6)"],
      ["Data", "The producer the table reads (e.g. press_suomi_obs for observations); empty: the product's"],
      ["Local time", "How the hour is read: the product zone, UTC, the station's zone, or as qdpress did"],
      ["Row height, Column width", "The size of a table cell, in points"],
      ["Name column, Header row", "The width of the town names and the height of the weekday row (empty: none)"],
      ["Town names, Times, as", "Show or hide the headers; the time format (%a weekday, %-d.%-m. date, %H:%M time)"],
      ["Stripe every, Lines", "Shaded rows and lines between the columns or rows: light blue stripes and thin grey lines unless a stylesheet colours them"],
      ["Create table.css, Use table.css", "Makes the customer stylesheet of stripes and lines (layers/table.css, starting from the default colours), or uses the one there is; the stripes and lines get its classes"],
      ["Towns: edit a cell, Enter", "Changes the town; × removes it (one stays); the last row adds one"],
      ["Cells: Add cell", "A number (a parameter), a symbol of a symbol set, the town name, the time or a fixed text"],
      ["Cells: dx, dy, Decimals, Size", "Where in the table cell it is drawn, the decimals of a number, the size of a symbol"],
      ["Cells: ×", "A factor the value is multiplied by first (e.g. 1.944 for m/s to knots); number, symbol and text cells"],
      ["All settings", "Every key of the table, as for any layer"],
    ],
  },
  {
    id: "press-chart", title: "Press chart", category: "Press", level: 3,
    intro: "A small time series chart of one place over a period of days: observed or forecast temperatures as lines, precipitation as bars, normals as marks. Each series reads its own data; a red line above the form says what the server would refuse.",
    rows: [
      ["x, y, width, height, Font", "Where the chart is and its size in points; the font of its labels and title"],
      ["Place: Name, Lon, Lat", "Where forecasts and normals are read (interpolated at the point)"],
      ["Place: Station", "The observation station (fmisid) of the observation series, e.g. 100971 Helsinki Kaisaniemi; needed when any series is an observation"],
      ["Period", "This month so far, the last 30 or 60 days, or the last 12 months by month; From and To are days (and months) from the product day, -1 is yesterday"],
      ["Slots", "A point or bar per day, or per month; a slot per month gives every series an aggregate (a sum for bars, else the mean)"],
      ["Series: type", "line, bar (from 0 to the value) or mark (a short line at the value, e.g. a normal)"],
      ["Series: Data", "Empty: the chart's data (the forecast model); opendata_daily or daily: observations of the station"],
      ["Series: Parameter", "Observations: MaximumTemperature, MinimumTemperature, rrmon (opendata_daily) or tmax, tmin, tday, rrday (daily); forecasts: a querydata parameter"],
      ["Series: colour", "Sets the colour of the series' class in the product styles; with a stylesheet (css) the colours are there instead"],
      ["Series: Combine, hours", "Forecasts: the value at the hour, or the min, max, mean or sum over hours of each day (e.g. max over 8-19); also how the days of a month combine"],
      ["Series: skip missing days", "A day without data does not empty its month (or window)"],
      ["Series: Dash, Width, Shift", "A dash pattern such as 2, 1; the width of a bar or mark as a part of the slot and its shift (two side by side: width 0.4, shift -0.2 and 0.2)"],
      ["Add series", "Observed highest or lowest temperature, observed daily or monthly precipitation, forecast day maximum, night minimum or daily precipitation"],
      ["Dates as, Every", "The date labels (%-d day, %-d.%-m. date, %~b month) and how many slots apart they are"],
      ["Values at most, Label every, Grid lines", "The most value ticks, which of them get a number, and lines across at every tick"],
      ["Title", "None, a text, or the date of the last day (e.g. %~B %Y = Marraskuu 2026); 'from' adds the first day when it differs (Lokakuu - Marraskuu 2026)"],
      ["All settings", "Every key of the chart, as for any layer"],
    ],
  },
  {
    id: "press-customise", title: "Template customiser", category: "Press", level: 2,
    intro: "The fields the product's template exposes, with the page beside it. Fields are chosen with ☆ in the Press view.",
    rows: [
      ["Enter or leaving a field", "Saves the value; the page shows it about 10 s later"],
      ["Add location, remove", "Adds or removes a row of a location list, such as the towns of a table, a map or sunrise and sunset (one row always stays)"],
      ["Column (sunrise and sunset towns)", "The town's distance from the first column; empty: the block's step"],
      ["A field of several layers", "Some fields set the same setting in several layers (the towns and box of a map shown at four times): one change writes them all"],
    ],
  },
  {
    id: "scale-editor", title: "Colour scale", category: "Product", level: 2,
    intro: "The bands of an isoband or isoline layer: limits, names, colours, and the operations on them. Each operation is one undoable change; files used by other products ask first.",
    rows: [
      ["Click a band", "Selects it for Split, Merge with next and Densify"],
      ["Split…, Merge with next, Insert…, Shift…", "Change the limits; names follow the scale's pattern and CSS rules follow the classes"],
      ["Regenerate names…, Apply palette…, Copy palette from…", "Rename by a pattern; colour the bands by 2-5 stops; take another scale's colours"],
      ["Densify into 2-4 parts", "Splits the selected band, or every band, into equal parts; the pieces get colours from the band's towards the next band's"],
      ["Checks: look alike", "Neighbouring colours closer than CIEDE2000 5 (computed), also as seen with deuteranopia or protanopia"],
      ["Checks: lightness", "A lightness that changes direction more than once is hard to read without the legend (heuristic)"],
      ["Checks: 0 °C edge, 5 °C bands", "The convention of the converted temperature scales; Shift the limits puts an edge at 0"],
      ["Checks: CMYK palette", "Colours of a press product's scale missing from its press.palette (the ICC gamut is not checked here)"],
      ["Commonly used with …", "The scales the customer's products use for the same parameter, most used first; Copy its colours"],
    ],
  },
  {
    id: "smoothing", title: "Smoothing", category: "Product", level: 2,
    intro: "The smoothing of an isoband, isoline or isolabel layer in pipeline order: the grid, the cells and the contours. Presets fill a form; Apply writes it.",
    rows: [
      ["Printed style for <parameter>", "The setting that reproduces the qdpress/shape2ps maps for this kind of parameter; not a claim of accuracy"],
      ["grid cell (m), metres per pixel", "Rule 9.8 sizes the box grid smoother from them; known producers and the product's projection fill them in"],
      ["Printed style buttons", "Fill the smoother or filter form (or remove a grid smoother for precipitation); then Apply"],
      ["Presets, Apply, Remove, Reset", "Generic starting points; write the form; remove the setting; undo the typing"],
    ],
  },
  {
    id: "suggestions", title: "Suggestions", category: "Product", level: 3,
    intro: "Suggestions for the open product. Rules and checks of the rendered page run quietly after each change; the button at the right end of the preview toolbar shows only when there is something to suggest. Nothing is applied by itself.",
    rows: [
      ["Suggestions (n)", "Opens or closes the list, grouped by layer or block"],
      ["printed style, convention, computed, heuristic", "The basis of a suggestion: the look of the qdpress/shape2ps maps, what the products use, measured, or a rule of thumb"],
      ["approximate", "Text measured with the browser's fonts, which may differ from the server's (the press canvas loads the server's fonts when the editor runs on the same machine)"],
      ["Overlaps", "Symbols and numbers of different towns or layers drawn over each other on the press page; a pointgrid can thin by distance (the earlier locations stay)"],
      ["Texts reach outside their columns, Names are wider…", "Table texts beyond their cells: a wider column or name column"],
      ["Lines are wider than the text box, run outside the shape", "A smaller font; for Finnish and Swedish long words, qdpress hyphenation"],
      ["Jagged contours", "Contours of straight segments that look unsmoothed (calibrated on the converted maps): the Bezier filter"],
      ["Specks", "Many tiny contour rings where the printed style would smooth the grid: a grid smoother"],
      ["Check data coverage…", "Draws the selected contour (else the first) with 40 narrow test bands: data outside the scale's limits, or most of the map in a few bands"],
      ["Check for lost extremes…", "Draws it without its grid smoother: bands the smoother shrinks to less than half (small cores, maxima)"],
      ["Check at double size…", "Draws the weather map twice as large: whether the contours stay smooth"],
      ["Probes", "One extra render each, never saved; only when you press the button"],
      ["Preview…", "Shows the change as a diff; Apply writes it as one undoable change"],
      ["Dismiss", "Hides the suggestion until the browser session ends"],
    ],
  },
];

export const topicById = (id: string): HelpTopic | undefined => HELP_TOPICS.find((t) => t.id === id);
