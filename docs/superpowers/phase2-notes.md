# Phase 2 (read-only browser): execution notes

Plan: `docs/superpowers/plans/2026-11-07-phase2-browser.md`. This file records the decisions taken during execution that amend the plan, and the minor findings deferred to later phases.

## Rulings

- Ruling R1: CheckoutState opts (and createApp opts) accept an optional `pause?: () => Promise<void>` passed to buildCheckoutIndex (default setImmediate promise) so the "answers while indexing" test can hold the build — plan omitted the injection point — cost if wrong: one extra test-only option.
- Ruling R2: the absolute checkout path is allowed in StatusDto.checkout and TreeDto.checkout only (shown in the status bar; local server); the leak test asserts the temp root appears in no other field — spec §7.4 concerns paths taken as input, plan Global Constraint narrowed to file references — cost if wrong: trivial.
- Ruling R3: Home derives root/product counts from /api/tree (StatusDto has none) — cost if wrong: none.
- Ruling R4: compact one-line arrays keep phase 1's `[ 1, 2 ]` spelling; plan's `[1, 2]` was illustrative — existing formatCompact tests define the style — cost if wrong: cosmetic.
- Ruling R5: during a rebuild /api/search and /api/problems serve the previous index with indexing:true (empty only before the first index) — plan says the previous index keeps serving; "empty while indexing" read as first build — cost if wrong: trivial.
- Ruling R6: commits by Sonnet subagents carry 'Co-Authored-By: Claude Sonnet 5.5' instead of the plan's Opus line; kept (accurate attribution, no history rewrite) — cost if wrong: cosmetic trailer difference.
- Ruling R7: "highlights line" requires a visible line decoration, not just the CodeMirror selection — a followed source link must show its line — cost if wrong: small extra prop.
- Ruling R8: the 2-week dependency rule applies to the whole installed tree (transitive included) — the plan wrote it for direct deps only; regenerate with npm --before — cost if wrong: an older transitive patch level.

## Results

- Tests: core 375, server 44, ui 59; opt-in checkout suite (WMS_CONF) core 7 + server 4.
- Real checkout (~/wms-conf): all 1,761 products answer (slowest 738 ms), all 6,118 files answer; the index is ready in about 6–9 s, and the API answers during indexing in about 0.2 s; the checkout is byte-identical afterwards.
- The lockfile has nothing published after 2026-10-24 (211 package versions checked); npm audit: 0 high/critical, 3 moderate (glob/minimatch via @fastify/static 10.1.7; 10.1.10 becomes eligible 2026-11-18).

## Deferred minor findings

- Task 1: minor (deferred): spec §3 still says "One repository (~/wms-editor)" (dir not renamed)
- Task 2: minor (deferred): no nodeFs test that listLayerFiles/listResourceFiles skip symlinked dirs
- Task 2: minor (deferred): listFilesUnder lists file symlinks (isFile follows) — confinedFs (Task 6) must hide outside targets
- Task 2: minor (deferred): no RED raw output in report (summary only)
- Task 3: minor (deferred): CRLF sourceLines test asserts only some indices
- Task 3: minor (deferred): no sourceLines tests for comments before/after root, trailing same-line comment, multi-line block comment (R10 paths)
- Task 3: minor (deferred): resolved tests lack expanded-array, scalar-root, empty-container cases
- Task 3: minor (deferred): formatResolved layout O(n·depth) recomputation
- Task 4: minor (deferred): no test for unresolvable layer entries (string/null in layers); views non-array/empty fallback undocumented
- Task 5: minor (deferred): each product resolved twice (builder + validateProduct) — longer index build
- Task 5: minor (deferred): search lowercases/joins every hit per query — precompute
- Task 5: minor (deferred): SearchHit.file / ProductProblems.product.file absolute — Task 7 DTO must convert (leak test there)
- Task 6: minor (deferred): TOCTOU between realpath and read (needs checkout write access) — document
- Task 6: minor (deferred): list() realpath per entry (O(n) syscalls)
- Task 6: minor (deferred): @fastify/static 10.1.10 fixes 3 moderate advisories; eligible under 2-week rule on 2026-11-18
- Task 7: minor (deferred): products absent from previous index get errors:0/warnings:0 during rebuild (should omit counts)
- Task 7: minor (deferred): failed index build → state "ready" with no index, no retry
- Task 7: minor (deferred): /api/file size via fs.statSync bypasses confined Fs
- Task 7: minor (deferred): burst test can't count dirty follow-up rebuilds
- Task 7: minor (deferred): 10×debounce cap → long bursts give several changed events
- Task 7: minor (deferred): leak test doesn't cover SSE; unbounded SSE buffer; 4xx bodies generic "Bad request"
- Task 8: minor (deferred): --port "" / 1e3 / 0x10 accepted via Number(); createApp errors give raw stack; no force-exit timeout on close; duplicate no-watch option; cli test gaps (port validation, progress lines, watcher-enabled shutdown); lines() helper rejects late/unhandled
- Task 9: minor (deferred): api errors surface raw (network TypeError; generic "Request failed (404)") — Task 10 needs 404-aware handling; badge "1 warnings" plural; no out-of-order search response test
- Task 9: minor (deferred): current item added by a later tree refresh isn't auto-expanded; Search key={i}; sorted hits computed twice
- Task 10: minor (deferred): no tests for resolved-mode markers, hover tooltip/link, stale-response race; eslint-disable on load deps; vite chunk-size warning
- Task 10: minor (deferred): no test for raw issue mapped to nearest preceding line
- Task 11: minor (deferred): Top codes column sort compares joined strings
- Task 11: minor (deferred): every change refetches the open FileView (accepted cost); jsdom Range stubs in test/setup.ts
- Task 12: minor (deferred): git spawn status unchecked; errors ?? 0 vacuity; redundant else; file bodies not compared to disk
- Task 12: minor (deferred): issue list shows INFO before WARNING (no severity sort); a11y tree showed dali "pv" item without a name (API has it; likely tool quirk)
- Final: minor (deferred): directory swap can add one spurious path to a changed event; watcher error on a live dir unwatches it until parent changes; CLI prints no "failed" line for a failed build; symlinked dirs inside roots not watched; @fastify/static 10.1.10 (3 moderate advisories) eligible 2026-11-18
