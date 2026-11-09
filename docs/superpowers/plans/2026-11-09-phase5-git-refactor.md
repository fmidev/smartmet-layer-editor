# Slayer Phases 5–6 — Git, Linters, Suggestions and Refactoring Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Complete Slayer v1 and phase 6.
- Phase 5 adds git and linters, so a meteorologist can go from "open product" to "edited, previewed, linted, committed on a feature branch, PR opened" without leaving the editor.
- Phase 6 adds suggestions and refactoring that shorten the configuration, each proven equivalent before it is written.

**Architecture:**
- **Server, phase 5:**
  - `git.ts` runs the `git` executable without a shell, with fixed argument lists and confined paths.
  - `lint.ts` runs the checkout's own linters on changed files and parses their output.
- **Core, phase 6:**
  - duplication analysis over the checkout index;
  - refactoring planners that return file edits, creations and deletions;
  - an equivalence prover that resolves every affected product before and after on an overlay file system.
- **Server, phase 6:**
  - the refactoring routes, which preview, prove, apply through the existing writer (undoable) and optionally check against smartmetd;
  - the writer gains file deletion, for refactoring only.
- **UI:** a git panel, a lint view, inline suggestions, a duplication report and a refactoring dialog.

**Tech Stack:** as phases 2–4. No new runtime dependencies. Git is the system `git`. Linters come from the checkout's `node_modules`, plus `xmllint` and `java`/vnu as `validate-*.sh` use them.

**Spec:** `docs/superpowers/specs/2026-11-07-wms-editor-design.md`:
- phase 5 = §10 item 5, §7.1.2 linters, §7.2 git;
- phase 6 = §10 item 6, §8 (8.2 suggestions, 8.3 refactoring, 8.4 equivalence proof) and §9(d).

Earlier rulings: `docs/superpowers/phase1-notes.md`, `phase2-notes.md`, `phase3-notes.md`.

## Global Constraints

- Work on branch `phase5-git-refactor` from `master`. Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- Dependencies, `core` browser-safety and security: as in the phase 3–4 plan.
  - Exact pins, each published on or before 2026-10-26; install with `npx -y npm@11 install --before=2026-10-26`.
  - Every `/api` route needs the token.
  - POST requests need `Content-Type: application/json`.
- **Never modify `~/wms-conf`. Never run a git command in it except read-only ones (`status`, `diff`, `log`, `rev-parse`, `remote -v`).**
  - All git tests use temporary repositories with a temporary bare repository as `origin`.
  - No test pushes to a network remote.
  - Whole-checkout tests copy the checkout and `git init` the copy.
- **CPU rule:**
  - run builds, tests and linters under `nice`, with at most 6 workers (`--maxWorkers=6`);
  - start a full suite only when the 1-minute load average (`/proc/loadavg`) is 8 or below;
  - never run two heavy jobs at once.
- **Kill processes by recorded PID only.** Never use `pkill -f` or `pgrep -f | xargs kill`.
- **Git safety (§7.2):**
  - **Calls:** git runs via `execFile("git", args, { cwd: checkout, env })`, never through a shell.
    - `env` sets `GIT_TERMINAL_PROMPT=0` and `GIT_OPTIONAL_LOCKS=0` for read commands, and `LC_ALL=C`. It keeps the user's credential helpers, so a push uses their stored credentials.
    - Arguments are fixed arrays. File paths come after `--` and are validated with `toAbs`.
  - **Never:**
    - force-push, reset, rebase, `clean`, or `checkout -- .`;
    - delete a branch;
    - change git config;
    - pass user text as an option.
  - **Branch names:** only `feature/<TICKET>`, where `TICKET` matches `^[A-Z][A-Z0-9]{1,15}-\d{1,7}$`.
  - **Push** refuses `main`, `master` and the remote's default branch.
  - **Discarding a file's changes** needs explicit confirmation in the request (`confirm: "discard"`), and only touches files under a root.
  - **Timeouts:** 60 s for fetch and push, 15 s otherwise. Commands run one at a time (serialised with the writer's queue).
- **Linter safety:** linters run with `execFile`, `cwd` = checkout, on an explicit file list, with a 120 s timeout and under `nice`. A missing tool is reported as "not available", never as a pass.
- **Refactoring (§8):**
  - Suggestions are never applied automatically.
  - Every refactoring shows the full diff and the equivalence result before it is written.
  - A refactoring whose proof fails cannot be applied.
  - Applying is one undoable batch.
  - Each refactoring is committed separately, if the user commits.

## Review Focus

1. **The working tree has uncommitted edits, possibly other people's, or the branch has diverged.** Expected: Start a change keeps or refuses, never loses edits (git's own refusal is surfaced). Commit includes only the files chosen. Push never forces. Tests: Task 1 Step 1 `start change keeps local edits`, `refuses non-fast-forward push`.
2. **Git needs credentials or the network is down.** Expected: no hang (`GIT_TERMINAL_PROMPT=0` plus timeouts) and a clear message. Test: Task 1 Step 1 `push without credentials fails fast`.
3. **A linter is missing or crashes.** Expected: reported as unavailable, not as a pass, and commit is blocked with "linters could not run" unless the user overrides. Test: Task 2 Step 1 `missing tool is not a pass`.
4. **A refactoring would change what the server publishes** (a layer name, title or abstract, or the stage-4 output of any affected product or variant). Expected: the proof fails, apply is refused, and the differences are shown. Tests: Task 6 Step 1 `proof fails on changed title`, Task 7 Step 1 `apply refused when proof fails`.
5. **The checkout changes between preview and apply.** Expected: apply refuses with 409 (base hashes), never writes a stale plan. Test: Task 7 Step 1 `stale plan conflict`.

---

## Phase 5 — Git and linters

### Task 1: server — git helpers

**Files:** Create `packages/server/src/git.ts`, `packages/server/test/git.test.ts`. Modify `api.ts`, `dto.ts`, `security.ts` if needed, and `readonly.test.ts` (git.ts runs processes but writes no files itself).

**Interfaces:**
- `GitStatusDto`:
  - `isRepo: boolean`
  - `branch?: string`, `detached?: boolean`
  - `defaultBranch?: string`: from `refs/remotes/origin/HEAD`, else `main`
  - `onDefault: boolean`
  - `upstream?: string`, `ahead?: number`, `behind?: number`
  - `changed: { file: RelPath; status: "modified" | "added" | "deleted" | "renamed" | "untracked"; staged: boolean }[]`: only paths under the roots; other changes are counted in `otherChanges: number`
  - `remote?: { name: "origin"; webUrl?: string }`: the https URL derived from `https://`, `git@host:owner/repo.git` or `ssh://` forms
  - `ticket?: string`: parsed from `feature/<TICKET>`
- Routes:
  - `GET /api/git/status`
  - `GET /api/git/diff?file=<rel>` → `{ file, old?: string; new?: string; binary?: true }`: old = HEAD's version (`git show HEAD:<path>`), new = the working file
  - `POST /api/git/start { ticket }` → fetches origin, then `git switch -c feature/<T> --no-track origin/<default>`.
    - Git's own refusal (local changes that would be overwritten, branch exists) → 409 with git's message, checkout path redacted.
    - If `feature/<T>` already exists locally → `git switch feature/<T>`.
  - `POST /api/git/commit { files: RelPath[]; message: string; overrideLint?: boolean }` →
    - runs Task 2's linters on `files` and refuses (422 with the results) if there are errors and no override;
    - `git add -- <files>`, then `git commit -m <message> -- <files>`, so other staged files are not included;
    - the message must be non-empty, at most 5000 characters, with no NUL.
    - Returns `{ commit: string }`.
  - `POST /api/git/push` → `git push -u origin HEAD:refs/heads/<branch>`, only for `feature/*` branches. Never `--force`.
    - Returns `{ pushed: true; prUrl?: string }`. `prUrl` = `<webUrl>/compare/<default>...<branch>?expand=1` for GitHub-style hosts.
  - `POST /api/git/pr { title, body }` → uses `gh pr create --head <branch> --base <default> --title --body`, only when `gh auth status --hostname <remote host>` succeeds. Otherwise 409 `{ prUrl }` for the browser.
  - `POST /api/git/discard { file, confirm: "discard" }`:
    - tracked file → `git restore --source=HEAD --staged --worktree -- <file>`;
    - untracked file → removed through the writer (undoable);
    - files outside the roots are refused.
- The git status is refreshed after writes and git operations, and sent as an SSE event `{ type: "git", status }`.

- [ ] **Step 1: Write the failing tests.** Each test uses a temporary repo with a bare `origin`:
  - `status lists changed files under roots only`
  - `diff old/new`
  - `start change creates feature branch from origin default`
  - `start change keeps local edits`
  - `start with existing branch switches`
  - `invalid ticket 400`
  - `commit only chosen files`
  - `commit message validation`
  - `push feature branch` (to the bare repo)
  - `refuses push of main`
  - `refuses non-fast-forward push` (no force)
  - `push without credentials fails fast` (an `http://127.0.0.1:<closed port>/x.git` remote, prompt disabled, finishes in under 20 s)
  - `prUrl from https and ssh remotes`
  - `discard needs confirm`
  - `discard restores tracked file`
  - `paths outside roots refused`
  - `not a repo → isRepo false`
  - `git errors redacted`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the server suite. Expected: PASS.
- [ ] **Step 5: Commit** `server: git helpers`

### Task 2: server — repository linters

**Files:** Create `packages/server/src/lint.ts`, `packages/server/test/lint.test.ts`. Modify `api.ts`, `dto.ts`.

**Interfaces:**
- `LintResultDto = { tools: { name: "eslint" | "stylelint" | "xmllint" | "vnu"; available: boolean; ran: boolean; reason?: string }[]; problems: { file: RelPath; line?: number; column?: number; severity: "error" | "warning"; rule?: string; message: string; tool: string }[] }`
- `lintFiles(checkout, files: RelPath[])`:
  - `.json`/`.jsonc` → `<checkout>/node_modules/.bin/eslint --format json -- <files>` (the checkout's own config);
  - `.css` → `stylelint --formatter json -- <files>`;
  - other files under the roots, excluding `.json`, `.jsonc`, `.css`, `LICENSE` and dot-files, the same set as `validate-xml.sh` → `xmllint --noout <file>` per file;
  - the SVG fragments that `validate-svg.sh` validates → its wrapping rule, ported (read the script), then `java -jar node_modules/vnu-jar/build/dist/vnu.jar --format json`.
  - A tool that is missing (no `node_modules`, no `xmllint`, no `java`) → `available: false` with the reason.
  - Exit codes are parsed: lint failures are problems, crashes are a reason.
  - Lines and columns are mapped from the tools' JSON.
- Routes:
  - `POST /api/lint { files }` → LintResultDto;
  - `GET /api/lint/changed` → lints the files changed in git status (Task 1).
- Commit gating (used by Task 1):
  - an error, or a tool that should have run but could not, blocks the commit;
  - warnings do not block;
  - `overrideLint` lets the commit through, and the commit message records nothing extra.

- [ ] **Step 1: Write the failing tests.** Fixtures: a temporary checkout with a small `package.json` and `node_modules` symlinked from `~/wms-conf/node_modules` (read-only use) when it exists; otherwise these tests are skipped with a message. Tests:
  - `eslint problems mapped`
  - `stylelint problems mapped`
  - `xmllint error mapped`
  - `svg fragment validated` (skipped when java is missing)
  - `missing tool is not a pass`
  - `only listed files linted`
  - `commit blocked on error`
  - `override allows commit`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `server: repository linters`

### Task 3: UI — git panel and lint view

**Files:** Create `packages/ui/src/components/GitPanel.tsx`, `DiffView.tsx`, `LintList.tsx`, tests `git-panel.test.tsx`. Modify `App.tsx` (route `#/git`, status-bar branch indicator), `StatusBar.tsx`, `api.ts`, `styles.css`.

**Behaviour (§7.2):**
- **Status bar:** shows the branch; it is red with "editing on main" when `onDefault`.
- **Banner:** product and file views show "You are editing on <main>. Start a change to work on a feature branch." with a Start a change button.
- **Git panel (`#/git`):**
  - **Header:** branch, ahead/behind, and the remote web URL.
  - **Start a change:** a ticket field (validated as on the server) and a button; git's own messages are shown verbatim.
  - **Changed files:** a list with checkboxes (default: all files changed under the roots), status letters and a Diff link.
  - **Side-by-side diff:** reuses the LCS line diff, with only changed regions shown plus 3 context lines.
  - **Lint:** a "Lint changed files" button. Results are grouped by file, with links to file:line in the file view. Tool availability is shown.
  - **Commit:**
    - the message is prefilled `[<TICKET>] `;
    - it is disabled while the message is only the prefix;
    - lint errors or unavailable tools require ticking "Commit anyway (linter problems)".
  - **Push:** enabled on `feature/*` with commits ahead. On success it shows "Open pull request" (the `prUrl` link, `target=_blank rel=noopener`) and "Create PR with gh" when available.
  - **Discard:** a per-file Discard button with an in-page confirm naming the file. No `window.confirm`.
- Live updates via the SSE `git` event.

- [ ] **Step 1: Write the failing tests** (mocked api):
  - `banner on main`
  - `start change validates ticket`
  - `changed files and diff`
  - `commit prefilled message`
  - `lint blocks commit until override`
  - `push shows PR link`
  - `discard confirms`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the UI suite, typecheck, build. Expected: PASS.
- [ ] **Step 5: Commit** `ui: git panel and linters`

### Task 4: Phase 5 acceptance on a copy

**Files:** Create `packages/server/test/checkout/git.test.ts`.

The test is opt-in via `WMS_CONF`. It runs on a temporary copy of the checkout (excluding `.git` and `node_modules`, with `node_modules` symlinked), with `git init`, an initial commit, a bare `origin` with `main`, and `origin/HEAD` set.
- Start the app.
- `POST /api/git/start { ticket: "PAK-12345" }`.
- Edit a CSS colour through `/api/scale/op`.
- `GET /api/lint/changed` gives no errors.
- Commit with `[PAK-12345] test`.
- Push to the bare origin; the bare repo has `feature/PAK-12345` with that commit.
- `prUrl` is derived from a faked https `origin` URL: set the push URL to the bare repo and the fetch URL to `https://github.com/fmidev/x.git`, or test `prUrl` separately.
- `~/wms-conf` is byte-identical, and its `git status` is unchanged.

- [ ] **Step 1: Write the test.**
- [ ] **Step 2: Run** it with the load average at 8 or below. Expected: PASS.
- [ ] **Step 3: Commit** `acceptance: git and linters on a copy`

## Phase 6 — Suggestions and refactoring

### Task 5: core — duplication analysis and suggestions

**Files:** Create `packages/core/src/refactor/duplicates.ts`, `packages/core/test/duplicates.test.ts`. Modify `index/checkout-index.ts` (keep what it needs), `index.ts`.

**Interfaces:**
- `findDuplicateFiles(index): { files: string[]; bytes: number; keep: string; reason: string }[]`
  - Identical include JSON files and CSS files are grouped by content hash; the index already has hashes.
  - `keep` prefers a file under `resources/` when the group spans customers, otherwise the most-referenced file, then the shortest path.
- `findRepeatedBlocks(products, minCount = 3): { hash: string; text: string; occurrences: { file: string; path: JsonPath }[]; existingInclude?: string }[]`
  - Blocks are object or array values of at least 3 lines in the compact format, as written in product files (raw, not resolved), repeated verbatim in at least `minCount` places. Match on structure (deep-equal parsed values), not on bytes.
  - `existingInclude`: an existing include file whose content equals the block.
- `findVariantGroups(wmsProducts, maxDiff = 6): { products: string[]; differing: { path: JsonPath; values: Record<string, JsonValue> }[] }[]`
  - Products are compared by their raw values: same structure, at most `maxDiff` differing leaf values. Products that already have `variants` are skipped.
  - Spec §8.1 expects about 158 groups with 801 products on the real checkout.
- `rankSavings(...)`: estimated lines and bytes removed. The report is sorted by savings.
- `suggestionsFor(product): Suggestion[]`, where `Suggestion = { kind: "use-include" | "variant-of"; message: string; target: …; savingLines: number }`, giving the two §8.2 messages.

- [ ] **Step 1: Write the failing tests** on a fixture checkout: `duplicate files grouped and keep chosen`, `repeated block found with existing include`, `variant group within maxDiff`, `products with variants skipped`, `suggestions for product`.
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the core suite plus `WMS_CONF=~/wms-conf nice npm run test:checkout -w @smartmet-layer-editor/core`. Record the real counts (duplicate groups, repeated blocks, variant groups) in the report and compare them with §8.1. Analysis over the whole checkout must finish in under 30 s.
- [ ] **Step 5: Commit** `core: duplication analysis and suggestions`

### Task 6: core — refactoring planners and equivalence proof

**Files:** Create `packages/core/src/refactor/actions.ts`, `packages/core/src/refactor/proof.ts`, `packages/core/test/refactor.test.ts`. Modify `index.ts`.

**Interfaces:**
- `type RefactorPlan = { kind: "use-include" | "extract-include" | "consolidate" | "merge-variants"; title: string; edits: FileEdits /* absolute paths */; creates: { file: string; text: string }[]; deletes: string[]; affected: string[] /* products whose resolution must be proven */ }`
- Planners:
  - `planUseInclude(co, occurrence, includeFile)` and `planExtractInclude(co, occurrences, newFile)`:
    - the block is replaced by `"json:<ref>"`;
    - `<ref>` is the shortest name that `resolveJsonInclude` resolves to the file from that product, verified;
    - the new file gets the block's text, formatted in repository style.
  - `planConsolidate(co, group)`: every `json:` reference to a dropped copy is repointed to `keep`, with a reference that resolves to `keep` from each referencing product; CSS `css` settings likewise; the copies are deleted.
  - `planMergeIntoVariants(co, group)`: WMS only. Creates one product file with `variants`:
    - each variant has `name` = the original's layer name, and the original's `title` and `abstract`;
    - each differing setting becomes a `<qid>.<path>` key;
    - qids are added where needed, following the server's rules;
    - the file is placed in the group's common directory, with a name chosen to avoid clashes;
    - the originals are deleted.
    - Refused when a differing value is inside an array element, because variant keys cannot address array elements.
- `proveEquivalent(co, plan): { ok: boolean; checked: number; differences: { product: string; variant?: string; what: "name" | "title" | "abstract" | "stage4"; detail: string }[] }`
  - Resolves every affected product before and after on an overlay Fs (the checkout Fs plus the plan's edits, creates and deletes), at stage 4, for every WMS variant.
  - Compares the published layer names, titles and abstracts, and the stage-4 JSON deep-equal.
  - For merge-into-variants, the set of published layer names, with their titles, abstracts and stage-4 output, must be identical.

- [ ] **Step 1: Write the failing tests**:
  - `use include replaces block and proves`
  - `extract include`
  - `consolidate prefers resources and repoints`
  - `merge into variants proves equal`
  - `merge refused for array difference`
  - `proof fails on changed title`
  - `overlay never touches disk`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the core suite. Expected: PASS.
- [ ] **Step 5: Commit** `core: refactoring planners and equivalence proof`

### Task 7: server — suggestions, report and refactoring routes

**Files:** Create `packages/server/src/refactor.ts`, `packages/server/test/refactor.test.ts`. Modify `write.ts` (file deletion for refactoring batches, undoable), `api.ts`, `dto.ts`, `state.ts` (the duplication report is computed with the index rebuild, in the background, off the request path).

**Interfaces:**
- `GET /api/suggestions?product=<rel>` → Suggestion DTOs.
- `GET /api/duplicates` → the ranked report (duplicate files, repeated blocks, variant groups), with `{ indexing }` while it is building.
- `POST /api/refactor/preview { kind, args }` → `{ planId, title, diff: { file, old?, new? }[], proof, baseHashes }`.
  - The plan is kept server-side for 10 minutes; the diff covers creates and deletes.
- `POST /api/refactor/apply { planId }`:
  - recomputes the plan and verifies the base hashes (409 if stale);
  - refuses with 422 if the proof fails;
  - writes as one batch through the writer (edits, creates, deletes) with label `<title>`, so it can be undone;
  - returns EditResponse plus `serverCheck?: { status: "pending" }`.
- **Server check (§8.4), when smartmetd is connected:**
  - before applying, record GetCapabilities layer names, titles and abstracts and the stage-4 `type=cnf` output for each affected layer;
  - after applying, poll for up to 90 s until the capabilities change (the rescan plus the 30 s cache), then compare;
  - send the result as an SSE event `{ type: "refactor-check", planId, ok, differences }`;
  - if the result differs, the UI offers Undo.
- **Write path:** deleting a file goes through the same confinement, lstat and regular-file checks. Undo restores it.

- [ ] **Step 1: Write the failing tests**:
  - `preview returns diff and proof`
  - `apply writes batch and undo restores all`
  - `stale plan conflict`
  - `apply refused when proof fails`
  - `delete confined`
  - `report while indexing`
  - `server check with fake upstream equal/different`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the server suite. Expected: PASS.
- [ ] **Step 5: Commit** `server: suggestions, duplication report and refactoring`

### Task 8: UI — suggestions, duplication report, refactoring dialog

**Files:** Create `packages/ui/src/components/Suggestions.tsx`, `DuplicatesView.tsx`, `RefactorDialog.tsx`, tests. Modify `ProductView.tsx`, `App.tsx` (route `#/duplicates`, a tree or home link), `api.ts`.

**Behaviour:**
- The product view shows the suggestions as dismissible notes (dismissal is remembered per session).
- **Duplication report:** three sections (duplicate files, repeated blocks, variant groups), ranked by savings, each with an action button.
- **Refactoring dialog:**
  - title, full diff (DiffView) and proof result (✓ N products and variants identical, or the differences);
  - Apply is disabled unless the proof is ok;
  - after applying, it shows the server check's progress and result, with Undo if it differs;
  - it offers "Commit this refactoring", which opens the git panel with the files preselected and the message `[<TICKET>] <title>`.
- No `window.confirm`.

- [ ] **Step 1: Write the failing tests**:
  - `suggestion shown and dismissed`
  - `report sections ranked`
  - `dialog shows diff and proof, apply disabled on failure`
  - `server check result and undo offer`
  - `commit this refactoring preselects files`
- [ ] **Step 2: Run.** Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the UI suite, typecheck, build. Expected: PASS.
- [ ] **Step 5: Commit** `ui: suggestions, duplication report, refactoring`

### Task 9: Phase 6 acceptance (§9(d)) and docs

**Files:** Create `packages/server/test/checkout/refactor.test.ts`. Modify `README.md`, the spec (phases done; any ruling-driven amendments), and `docs/superpowers/phase5-notes.md` (created by the controller).

- The test is opt-in via `WMS_CONF`. On a temporary copy (as in Task 4) it applies one of each refactoring kind to a sample group picked from the real analysis:
  - a duplicate CSS group;
  - an existing include used for a repeated block;
  - an extracted include;
  - one variant group of 3 or more products.
- For each one:
  - the proof is ok;
  - the repository linters report no new problems for the touched files;
  - undo restores the copy byte for byte.
- Then it applies all of them together, proves, and commits on a feature branch in the copy's own git.
- With `SMARTMETD_REAL=1`, it also runs the server check for the variant merge, against a managed smartmetd on the copy.
- Finally it confirms `~/wms-conf` is unchanged.
- **README:** git panel, linters, suggestions and the report, refactoring and its proofs; the status says all phases are done.

- [ ] **Step 1: Write the test.**
- [ ] **Step 2: Run** it with the load average at 8 or below. Expected: PASS.
- [ ] **Step 3: Update the docs.**
- [ ] **Step 4: Commit** `acceptance: refactoring on a copy; docs`
