# Press product browser and demo copies — design

2026-11-27. Status: proposed.

## Intent

See every existing press product of a Dali customer as it looks with the current forecast, and start a new
customer's product from one of them. Two uses of a copy were named: a **demo** to show a prospective paper
(first), and later the **setup** of a paper that signed up. This design covers the browser and the demo copy;
the setup path builds on the same copy later.

## Goals

- A page listing a customer's press products as cards with a rendered preview, filterable by folder and name.
- Previews with the latest forecast by default ("now"), another time selectable (a local server may hold older test data).
- Slow is acceptable: previews fill in as they finish; a second visit is fast.
- A card opens a large preview with **Open** (Press view) and **Clone…** (a demo copy).
- A demo copy is a plain copy in the same Dali customer, with its own title, opened in the Press view.

## Non-goals

- Copying into another Dali customer directory with its partials, images and symbols (the setup path).
- Replacing a paper's artwork or logo in the copy, or guided setup fields (the setup path).
- Following includes to invalidate previews (a "Render again" button covers shared-file changes).

## Anti-goals

- A page that renders everything in the browser and grinds it to a halt.
- A copy that silently overwrites an existing product.

## Approaches

1. Previews. **Chosen: A, server-rendered PNG thumbnails cached on disk.** B was live SVGs in the browser like the
   Press view preview: no cache, but 0.5–1 MB of SVG per converted page, 60 at once, rendered again on every visit.
2. Where a demo copy goes. **Chosen: A, a plain copy in the same Dali customer** (default folder `products/demos/`),
   sharing partials, artwork and superblocks, so it renders at once. B was a copy into another customer directory
   with all its referenced files: the heavy part, which belongs to the setup path.

## Design

### Server

- `GET /api/press/products?customer=` — the customer's press products (files whose JSON has a `press` block):
  file, hash, folder, title, page size (`press.page`), template info if any. Reuses `listProducts`.
- `GET /api/press/thumbnail?file=&time=&refresh=1` — PNG of the product: Dali `type=png` from the configured
  SmartMet server (the preview upstream), `time` optional (absent = the server's default, the latest data).
  - Cached on disk in `$XDG_CACHE_HOME/smartmet-layer-editor/thumbnails/` (default `~/.cache/...`), keyed by
    file, the file's hash and the time rounded down to the hour (absent time: the current hour).
    `refresh=1` renders again. A failure is answered with the preview error body (status, text) and cached briefly
    (a few minutes) so that a failing product is not retried on every scroll.
  - At most 3 renders upstream at a time (a queue in the server); the rest wait.
  - The cache directory is pruned of files older than 7 days at start-up.
- No new write path: the copy uses the existing batch `create` (never overwrites).

### UI

- Route `#/press-browse` (link from Home, the Press panel and New press product): customer select, folder select
  (all / each folder), filter by name or title, time ("now" or a date-time), "Render again".
- Cards in a grid: the thumbnail (lazy: requested when the card scrolls into view), the name, the title, the page
  size; "rendering…" while waiting, the error text (e.g. no data for a producer) on failure.
- Clicking a card opens a panel with the large thumbnail and **Open** / **Clone…**.
- **Clone…**: a dialog with folder (default `products/demos`, created by the write), file name (checked with
  `productNameProblem`), title (default "<source title> (demo)"). The copy is the source text with `title` set
  and any `template.from` removed (a demo is a product, not a template copy); created through the batch `create`
  and opened in the Press view.
- "?" help topic `press-browse`; New press product mentions the browser as the way to start from an existing product.

### Tests

- Server: product listing (press blocks only), thumbnail cache key and hit/miss, concurrency limit, failure body;
  upstream mocked as in the preview tests.
- UI: cards render from the listing, lazy thumbnail URLs carry the time, Clone… makes one create edit with the new
  title and opens the Press view; name problems block it.
- In the running app: browse `press` with the local data time (2026-11-20 15:37Z), clone a converted product into `products/demos/`.

## Left to the builder

- Card size and grid layout; the large preview's layout.
- The exact error cache lifetime and the pruning age.
