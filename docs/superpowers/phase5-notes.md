# Phases 5–6 (git, linters, suggestions, refactoring) — execution notes

Plan: `docs/superpowers/plans/2026-11-09-phase5-git-refactor.md` (9 tasks, executed 2026-11-09 with subagent-driven development: one implementer and one reviewer per task, then a final whole-branch review). Spec: `docs/superpowers/specs/2026-11-07-wms-editor-design.md` §7.1–7.2, §8, §9(d).

## Rulings

- **R1** The commit route takes a lint hook. Without real linters, commits are blocked unless the user overrides.
  - A commit is blocked by any lint error, or by a linter that should have run but could not (for example vnu without Java).
- **R2** "On creating a new product, offer to add it as a variant" (§8.2) is out of scope: Slayer has no new-product action. Variant suggestions are offered for existing products instead.
- **R3** The commit timeout is 60 s, because repository hooks may run.
- **R4** The git panel offers commits only on `feature/*` branches. Push refuses `main`/`master` and the remote's default branch.
- **R5** Duplicate files are grouped per root, and variant candidates per customer: references only resolve within a root, and merged products stay inside one customer's directory.
- **R6** For a variant merge, a difference inside an array is written as a variant key on the nearest ancestor object with a qid. If the remaining path still goes through an array, the whole first array-valued member below that object is overridden (for example `l1.isobands`).
- **R7** Top-level arrays of plain values, such as `keyword`, are overridden whole by a top-level variant key.
- **R8** The equivalence proof compares a `css` setting by the content of the file it resolves to.
- **R9** Products without a `title` are never proposed for a variant merge (the server requires a name and a title for every variant). Groups that would need a qid added are ranked lower and show why.
- **R10** Refactoring is disabled when the checkout has symlinks under the roots: the equivalence proof does not model them. The real checkout has none.
- **R11** Without a file watcher (`--no-watch`), every refactoring preview and apply first rebuilds the probe index, so files changed outside the editor are always taken into account.

## Safety properties (verified in reviews)

- **Git:**
  - git runs without a shell, with fixed arguments and paths after `--`;
  - no force-push, reset, rebase, clean or branch deletion;
  - no credential or ssh prompts (`GIT_ASKPASS=""`, `SSH_ASKPASS` removed), so a push needing credentials fails fast with a hint;
  - fetch and push run outside the save queue;
  - a discard of an untracked or added file can be undone;
  - a commit includes only the chosen files, and re-checks them for changes made after linting.
- **Linters:**
  - the checkout's own eslint, stylelint, xmllint and vnu run without a shell and without caches;
  - a missing or crashed tool never counts as a pass;
  - SVG wrapping happens outside the checkout.
- **Refactoring:**
  - The proof works out the affected products itself: it records every file each product's resolution probes, including lookups that fail, and resolves every affected product and variant before and after the change, at stage 4.
  - Apply re-plans, compares the plan with the preview, checks base hashes and re-proves inside the save queue, then writes one undoable batch.
  - The analysis is lazy: opening a product never starts it.
  - A running SmartMet Server double-checks the change afterwards.

## Results on the real checkout (2026-11-09)

- **Duplication analysis** (1.8 s):

  | Finding | Count |
  |---|---|
  | Duplicate include JSON files | 324 in 147 groups |
  | Duplicate CSS files | 281 in 133 groups |
  | Repeated inline blocks | 604 (none can reuse an include the product can reach) |
  | Variant candidate groups | 73 mergeable groups: 66 prove equivalent, 6 need a qid on a view, 1 is blocked |

- **Proofs on the top 20 groups:** consolidate 20/20, extract an include 20/20, merge into variants 20/20.
- **Acceptance test on a temporary copy, with a real managed smartmetd:**
  - one refactoring of each kind (use-include skipped: there are no candidates);
  - no new lint problems;
  - undo restored the copy byte for byte;
  - all were committed together on a feature branch in the copy's git;
  - the server check of the variant merge was ok;
  - `~/wms-conf` is unchanged.
- **Phase 5 acceptance:** start a change, edit, lint, commit, and push to a local bare origin, with the PR URL derived.

## Parked minor items

- A watcher race of a few milliseconds between an outside write and its event.
- The server check compares stage-4 output for at most 40 layers, and skips layers whose output already failed before the change (most products have no data on this machine). The event reports the total and the truncation.
- The first refactoring preview after an edit waits 6–16 s for the probe index.
- vnu needs Java, which is not installed on this machine, so commits that touch SVG files need an override here.
