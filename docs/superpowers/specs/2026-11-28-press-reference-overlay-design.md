# Press canvas: the published page laid over the rendered one

**Intent.** Finishing a converted product means making the Dali page match the page the newspaper printed. Laying
the published page over the rendered one shows every difference in place, instead of comparing two windows.

**Approaches.** (1) The Slayer server lists the published pages of a product from a directory given at start-up
and rasterises a PDF's first page with `pdftoppm`; the canvas shows it over the page — picked: no new UI
dependency, PDFs and images alike, files never copied anywhere. (2) pdf.js in the browser — rejected: a large
dependency for one page, and the files would still have to be served. (3) The user uploads a file — rejected: the
pages already sit in one known tree (`<references>/<product>/`).

**Design (the user handed over the how, 2026-11-28).**
- `--references <dir>`: a directory of `<product name>/<files>`; a product's name is its file name without `.json`,
  matched without regard to case. Without the option the feature is hidden.
- `GET /api/press/references?product=<file>` lists the PDF, PNG, GIF and JPEG files, newest first.
  `GET /api/press/reference?product=&name=` returns the image: an image file as it is, a PDF's first page as PNG
  (cached by file, time and resolution). Only listed names are served.
- The canvas toolbar gets *Reference*: a choice of the files (or none), an opacity slider and a *Difference* switch
  (a difference blend: what matches turns black). It is stretched over the page, never takes clicks, and the
  choice is remembered per product in this browser.
- The canvas help gets a row for it.

**Left to the builder.** The resolution (sharp at the zooms used), the cache size.
