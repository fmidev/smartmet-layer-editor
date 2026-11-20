// Git for the checkout (spec §7.2): status, diffs, starting a change on a feature branch, committing
// chosen files, pushing the feature branch and opening a pull request. Git runs as the system `git`
// executable, never through a shell, with fixed argument lists: file paths come after `--` (validated
// with toAbs and taken literally, GIT_LITERAL_PATHSPECS) and user text only as an option's value
// (`--message=…`). Never: force-push, reset, rebase, clean, branch deletion or config changes
// (push -u records the upstream, as git does).
//
// Policy (the checkout's .slayer.json, git.requirePullRequest, default true): every change reaches the
// default branch through a pull request. The only exception is the emergency push (pushDefault), for a
// critical fix that cannot wait for review: it needs the default branch's name as an explicit
// confirmation, is a fast-forward only (never forced) and is logged. Projects that set it false push
// to the default branch as an ordinary step (still confirmed with the name, still never forced).
//
// Commands that read or change the working tree or the index run in the writer's queue
// (Editor.exclusive), one at a time, so a commit or a branch switch never interleaves with a save.
// fetch, push and gh run one at a time in a queue of their own, so a slow network never holds a save.
// Commands run in their own process group (no terminal: ssh cannot prompt) with GIT_TERMINAL_PROMPT=0,
// no askpass program, and a timeout (60 s for the network and a commit's hooks, 15 s otherwise); they
// keep the user's configuration and credential helpers. This module writes no file itself: an
// untracked file is discarded through the writer, so it can be undone.
import * as fs from "node:fs";
import * as path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import { isProbeFilename, type Checkout } from "@smartmet-layer-editor/core";
import type { GitChangeStatus, GitDiffDto, GitStatusDto, LintResultDto, RelPath } from "./dto.js";
import { toAbs } from "./paths.js";
import { runProcess, type RunResult } from "./run.js";
import { redact } from "./smartmetd.js";
import { SettingsReader } from "./settings.js";
import { MAX_PLANNED_FILES, Serial, sha256, type Editor, type Outcome } from "./write.js";

export type LintHook = (files: RelPath[]) => Promise<LintResultDto>;

export interface GitOptions {
  /** the repository's linters (Task 2); default: none configured, which blocks a commit unless overridden */
  lint?: LintHook;
  /** the gh executable (default "gh" on PATH) */
  gh?: string;
  /** files changed by git (a branch switch, a restore): reported like the writer's own writes */
  written: (files: RelPath[]) => void;
  /** the undo history was cleared because the branch changed (the reason, for the user) */
  historyCleared?: (reason: string) => void;
  log: (err: unknown) => void;
}

const TICKET = /^[A-Z][A-Z0-9]{1,15}-\d{1,7}$/;
const FEATURE = /^feature\/([A-Z][A-Z0-9]{1,15}-\d{1,7})$/;
/** A branch name read from git (origin's HEAD) that is safe to put in an argument and a URL. */
const SAFE_BRANCH = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;
const MAX_MESSAGE = 5000;
/** As many files as one refactoring may write, so its commit handoff is accepted. */
const MAX_FILES = MAX_PLANNED_FILES;
const MAX_TITLE = 256;
const MAX_BODY = 65_536;
const MAX_ERROR_TEXT = 4000;
/** Larger files are not sent for a diff (GitDiffDto.tooLarge), as /api/file. */
const MAX_DIFF_BYTES = 2 * 1024 * 1024;
const LOCAL_MS = 15_000;
const NETWORK_MS = 60_000;
/** A commit runs the repository's hooks (e.g. lint-staged): allowed the network timeout. */
const COMMIT_MS = 60_000;
const REFRESH_DEBOUNCE_MS = 200;
/** Git's words when it needed credentials it could not ask for. */
const NEEDS_CREDENTIALS = /terminal prompts disabled|could not read (Username|Password)|Authentication failed|Permission denied \((publickey|password)|Host key verification failed/i;
const CREDENTIALS_HINT =
  "Credentials are needed for origin and the editor cannot ask for them: store them with your git credential helper (or load your ssh key into ssh-agent), e.g. by running git fetch once in a terminal.";

const NOT_CONFIGURED: LintResultDto = {
  tools: (["eslint", "stylelint", "xmllint", "vnu"] as const).map((name) => ({ name, available: false, ran: false, reason: "Linters are not configured" })),
  problems: [],
};

/** Whether lint results block a commit: an error, or a tool that should have run but could not (`reason`, not `ran`). */
export function lintBlocks(r: LintResultDto): boolean {
  return r.problems.some((p) => p.severity === "error") || r.tools.some((t) => !t.ran && t.reason !== undefined);
}

/**
 * The https web URL of a remote URL in the https, scp-like (`git@host:owner/repo.git`) or ssh form;
 * undefined for anything else (local paths, file:, http:, transport helpers).
 */
export function webUrlOf(url: string): string | undefined {
  const m =
    /^https:\/\/(?:[^@/\s]*@)?([A-Za-z0-9][A-Za-z0-9.-]*(?::\d{1,5})?)\/(.+)$/.exec(url) ??
    /^ssh:\/\/(?:[^@/\s]*@)?([A-Za-z0-9][A-Za-z0-9.-]*)(?::\d{1,5})?\/(.+)$/.exec(url) ??
    /^(?:[A-Za-z0-9._-]+@)?([A-Za-z0-9][A-Za-z0-9.-]*):(?!\/)(.+)$/.exec(url);
  if (m === null) return undefined;
  const repo = m[2].replace(/\/+$/, "").replace(/\.git$/, "");
  if (!/^[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*$/.test(repo) || repo.split("/").some((s) => s === "." || s === "..")) return undefined;
  return `https://${m[1]}/${repo}`;
}

/** The browser's "open a pull request" URL on a GitHub-style host (github.com, github.<company>); else undefined. */
export function prUrlOf(webUrl: string, base: string, branch: string): string | undefined {
  let host: string;
  try {
    host = new URL(webUrl).hostname;
  } catch {
    return undefined;
  }
  if (host !== "github.com" && !host.startsWith("github.")) return undefined;
  return `${webUrl}/compare/${base}...${branch}?expand=1`;
}

// ---------------------------------------------------------------------------------------------
// Running commands

/** Variables that would point git at another repository than the checkout's. */
const REPOSITORY_VARS = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_COMMON_DIR", "GIT_NAMESPACE", "GIT_PREFIX"];

function commandEnv(read: boolean): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of REPOSITORY_VARS) delete env[k];
  env.LC_ALL = "C";
  env.GIT_TERMINAL_PROMPT = "0";
  env.GIT_LITERAL_PATHSPECS = "1";
  env.GCM_INTERACTIVE = "never";
  // No askpass program (git's GIT_ASKPASS, core.askPass, SSH_ASKPASS: a GUI dialog would hold the
  // request until the timeout): an empty GIT_ASKPASS stops git looking further. Credential helpers
  // still answer.
  env.GIT_ASKPASS = "";
  delete env.SSH_ASKPASS;
  env.SSH_ASKPASS_REQUIRE = "never";
  env.GH_PROMPT_DISABLED = "1";
  env.GH_NO_UPDATE_NOTIFIER = "1";
  env.NO_COLOR = "1";
  if (read) env.GIT_OPTIONAL_LOCKS = "0";
  return env;
}

/** Runs `cmd args` (git or gh) with the command environment. */
function runCommand(cmd: string, args: string[], cwd: string, read: boolean, timeoutMs: number): Promise<RunResult> {
  return runProcess(cmd, args, cwd, { env: commandEnv(read), timeoutMs });
}

// ---------------------------------------------------------------------------------------------
// Answers

/** A request answered early (validation, git's refusal). */
class Answer extends Error {
  constructor(readonly outcome: Outcome) {
    super("answer");
  }
}
const answer = (status: number, body: Record<string, unknown>): never => {
  throw new Answer({ status, body });
};
const bad = (error: string): never => answer(400, { error });

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const onlyKeys = (o: Record<string, unknown>, allowed: string[]) => Object.keys(o).every((k) => allowed.includes(k));

/** The index of the character after the `n`th space of `s` (fields of a porcelain v2 record). */
function afterFields(s: string, n: number): number {
  let i = -1;
  for (let k = 0; k < n; k++) {
    i = s.indexOf(" ", i + 1);
    if (i < 0) return -1;
  }
  return i + 1;
}

const changeKind = (c: string): GitChangeStatus => (c === "A" ? "added" : c === "D" ? "deleted" : c === "R" || c === "C" ? "renamed" : "modified");

const NOT_A_REPO: GitStatusDto = { isRepo: false, onDefault: false, changed: [], otherChanges: 0 };

// ---------------------------------------------------------------------------------------------
// The service

export class GitService {
  private readonly listeners = new Set<(s: GitStatusDto) => void>();
  private last: string | undefined;
  /** the branch of the last status read (noteBranch) */
  private seenBranch: string | undefined;
  private timer: NodeJS.Timeout | undefined;
  private closed = false;
  private readonly hide: (text: string) => string;
  /** fetch, push and gh: one at a time, outside the writer's queue (they do not touch the working tree) */
  private readonly network = new Serial();
  /** the repository's top directory (learnt from rev-parse) */
  private top: string | undefined;
  /** the checkout's .slayer.json */
  private readonly settings: SettingsReader;

  constructor(
    private readonly co: Checkout,
    private readonly editor: Editor,
    private readonly opts: GitOptions,
  ) {
    this.settings = new SettingsReader(co.path, opts.log);
    const hideCheckout = redact(co.path, "<checkout>");
    // The repository's top directory, when the checkout is below it, and credentials written into a
    // remote URL (https://user:token@host/…) never go out either.
    this.hide = (text) => {
      let t = hideCheckout(text);
      if (this.top !== undefined && this.top !== co.path) t = redact(this.top, "<repository>")(t);
      return t.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, "$1");
    };
  }

  /**
   * The branch seen in a status (switched here or outside). When it changes, the undo history is
   * cleared: its entries describe the files of the other branch, and undoing one would skip every file
   * ("already as the step leaves it") while reporting success.
   */
  private noteBranch(s: GitStatusDto): void {
    if (!s.isRepo) return;
    const now = s.detached === true ? "(detached HEAD)" : (s.branch ?? "(detached HEAD)");
    const was = this.seenBranch;
    this.seenBranch = now;
    if (was === undefined || was === now || this.editor.history.empty()) return;
    this.editor.history.clear();
    this.opts.historyCleared?.(`The branch changed from ${was} to ${now}: the undo history was cleared.`);
  }

  /** Called with the status whenever it differs from the last one sent. */
  onChange(fn: (s: GitStatusDto) => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.listeners.clear();
  }

  /** Files changed (a write, the watcher): the status is read again shortly. */
  noteChanged(): void {
    if (this.closed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh().catch((err) => this.opts.log(err)), REFRESH_DEBOUNCE_MS);
  }

  /** Reads the status (in the queue) and sends it when it changed. */
  async refresh(): Promise<GitStatusDto> {
    const s = await this.editor.exclusive(() => this.statusNow());
    this.publish(s);
    return s;
  }

  private publish(s: GitStatusDto): void {
    if (this.closed) return;
    this.noteBranch(s);
    const json = JSON.stringify(s);
    if (json === this.last) return;
    this.last = json;
    for (const fn of this.listeners) {
      try {
        fn(s);
      } catch (err) {
        this.opts.log(err);
      }
    }
  }

  private git(args: string[], opts: { read?: boolean; timeoutMs?: number } = {}): Promise<RunResult> {
    return runCommand("git", args, this.co.path, opts.read ?? false, opts.timeoutMs ?? LOCAL_MS);
  }

  /** Runs git and answers 409 with its (redacted) message when it fails; returns stdout. */
  private async must(args: string[], opts: { read?: boolean; timeoutMs?: number } = {}): Promise<string> {
    const r = await this.git(args, opts);
    if (r.code !== 0) answer(409, { error: "git", message: this.failure(args, r, opts.timeoutMs ?? LOCAL_MS) });
    return r.stdout.toString("utf8");
  }

  private failure(args: string[], r: RunResult, timeoutMs: number, cmd = "git"): string {
    const what = `${cmd} ${args[0]}`;
    if (r.spawnError === "ENOENT") return `${cmd} is not installed`;
    if (r.spawnError !== undefined) return `${what} could not run (${r.spawnError})`;
    let text = [r.stderr, r.stdout.toString("utf8")].map((t) => t.trim()).filter((t) => t !== "").join("\n");
    if (r.timedOut) text = `${what} timed out after ${timeoutMs / 1000} s${text !== "" ? `\n${text}` : ""}`;
    if (text === "") text = `${what} failed (exit code ${r.code ?? "none"})`;
    if (NEEDS_CREDENTIALS.test(text)) text = `${CREDENTIALS_HINT}\n${text}`;
    text = this.hide(text);
    return text.length > MAX_ERROR_TEXT ? `${text.slice(0, MAX_ERROR_TEXT)}…` : text;
  }

  /** The checkout's path inside its repository ("" at the top, else ending in "/"); undefined when not in one. */
  private async prefix(): Promise<string | undefined> {
    const r = await this.git(["rev-parse", "--show-toplevel", "--show-prefix"], { read: true });
    if (r.code !== 0) return undefined;
    const [top, prefix = ""] = r.stdout.toString("utf8").split("\n");
    if (top !== "") this.top = top;
    return prefix;
  }

  private async defaultBranch(): Promise<string> {
    const r = await this.git(["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"], { read: true });
    const name = r.code === 0 ? r.stdout.toString("utf8").trim().replace(/^refs\/remotes\/origin\//, "") : "";
    return SAFE_BRANCH.test(name) ? name : "main";
  }

  /** The current branch; undefined when detached. */
  private async branch(): Promise<string | undefined> {
    const r = await this.git(["symbolic-ref", "--quiet", "--short", "HEAD"], { read: true });
    return r.code === 0 ? r.stdout.toString("utf8").trim() : undefined;
  }

  private async originUrl(): Promise<string | undefined> {
    const r = await this.git(["remote", "get-url", "origin"], { read: true });
    return r.code === 0 ? r.stdout.toString("utf8").trim() : undefined;
  }

  /** Maps a repository-relative path to a checkout-relative one below a root; undefined otherwise. */
  private underRoots(prefix: string, p: string): RelPath | undefined {
    if (!p.startsWith(prefix)) return undefined;
    const rel = p.slice(prefix.length);
    return toAbs(this.co, rel) === undefined ? undefined : rel;
  }

  /** The status now. Call inside the queue. */
  async statusNow(): Promise<GitStatusDto> {
    const prefix = await this.prefix();
    if (prefix === undefined) return NOT_A_REPO;
    const r = await this.git(["status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"], { read: true });
    if (r.code !== 0) {
      this.opts.log(new Error(this.failure(["status"], r, LOCAL_MS)));
      return NOT_A_REPO;
    }
    const s: GitStatusDto = { isRepo: true, onDefault: false, changed: [], otherChanges: 0, requirePullRequest: this.settings.read().git.requirePullRequest };
    let head: string | undefined;
    let ab: [number, number] | undefined;
    const recs = r.stdout.toString("utf8").split("\0");
    for (let i = 0; i < recs.length; i++) {
      const rec = recs[i];
      if (rec === "") continue;
      if (rec.startsWith("# ")) {
        const [, key, ...rest] = rec.split(" ");
        const value = rest.join(" ");
        if (key === "branch.head") head = value;
        else if (key === "branch.upstream") s.upstream = value;
        else if (key === "branch.ab") {
          const m = /^\+(\d+) -(\d+)$/.exec(value);
          if (m !== null) ab = [Number(m[1]), Number(m[2])];
        }
        continue;
      }
      let file: string;
      let status: GitChangeStatus;
      let staged = false;
      if (rec.startsWith("? ")) {
        file = rec.slice(2);
        // the root check's probe exists for a moment and is never part of a change
        if (isProbeFilename(file.slice(file.lastIndexOf("/") + 1))) continue;
        status = "untracked";
      } else if (rec.startsWith("1 ") || rec.startsWith("2 ") || rec.startsWith("u ")) {
        const at = afterFields(rec, rec[0] === "1" ? 8 : rec[0] === "2" ? 9 : 10);
        if (at < 0) continue;
        file = rec.slice(at);
        if (rec[0] === "2") i++; // the original path follows
        const [x, y] = [rec[2], rec[3]];
        if (rec[0] === "u") status = "modified";
        else {
          staged = x !== ".";
          status = changeKind(staged ? x : y);
        }
      } else continue;
      const rel = this.underRoots(prefix, file);
      if (rel === undefined) s.otherChanges++;
      else s.changed.push({ file: rel, status, staged });
    }
    const defaultBranch = await this.defaultBranch();
    s.defaultBranch = defaultBranch;
    if (head === undefined || head === "(detached)") s.detached = true;
    else {
      s.branch = head;
      s.onDefault = head === defaultBranch;
      const t = FEATURE.exec(head);
      if (t !== null) s.ticket = t[1];
    }
    if (ab !== undefined) [s.ahead, s.behind] = ab;
    else if (s.branch !== undefined) {
      const c = await this.git(["rev-list", "--left-right", "--count", `refs/remotes/origin/${defaultBranch}...HEAD`], { read: true });
      const m = c.code === 0 ? /^(\d+)\s+(\d+)\s*$/.exec(c.stdout.toString("utf8")) : null;
      if (m !== null) [s.behind, s.ahead] = [Number(m[1]), Number(m[2])];
    }
    const url = await this.originUrl();
    if (url !== undefined) {
      const webUrl = webUrlOf(url);
      s.remote = { name: "origin", ...(webUrl !== undefined ? { webUrl } : {}) };
    }
    return s;
  }

  /** Runs a git operation in the queue; answers its outcome and sends the status afterwards. */
  private async operation(job: () => Promise<Outcome>): Promise<Outcome> {
    let outcome: Outcome;
    let status: GitStatusDto | undefined;
    try {
      [outcome, status] = await this.editor.exclusive(async () => {
        let o: Outcome;
        try {
          o = await job();
        } catch (err) {
          if (!(err instanceof Answer)) throw err;
          o = err.outcome;
        }
        return [o, await this.statusNow()] as const;
      });
    } catch (err) {
      if (err instanceof Answer) return err.outcome;
      throw err;
    }
    this.publish(status);
    return outcome;
  }

  /** Runs a network step outside the writer's queue (so saves go on meanwhile), then `next` unless it answered. */
  private async networkThen(step: () => Promise<Outcome | void>, next?: () => Promise<Outcome>): Promise<Outcome> {
    let early: Outcome | void;
    try {
      early = await this.network.run(step);
    } catch (err) {
      if (!(err instanceof Answer)) throw err;
      early = err.outcome;
    }
    if (early !== undefined) {
      await this.refresh().catch((err) => this.opts.log(err));
      return early;
    }
    return next === undefined ? { status: 500, body: { error: "Internal error" } } : next();
  }

  private async requireRepo(): Promise<string> {
    const prefix = await this.prefix();
    if (prefix === undefined) answer(409, { error: "not-a-repo", message: "The checkout is not a git repository" });
    return prefix!;
  }

  /** The changed files below the roots between two commits (for the index and the UI). */
  private async changedBetween(from: string, to: string): Promise<RelPath[]> {
    const r = await this.git(["diff", "--name-only", "-z", "--relative", from, to], { read: true });
    if (r.code !== 0) return [];
    return r.stdout
      .toString("utf8")
      .split("\0")
      .filter((f) => f !== "" && toAbs(this.co, f) !== undefined);
  }

  private async headCommit(): Promise<string | undefined> {
    const r = await this.git(["rev-parse", "--verify", "--quiet", "HEAD"], { read: true });
    return r.code === 0 ? r.stdout.toString("utf8").trim() : undefined;
  }

  // ---- routes

  async diff(rel: RelPath, abs: string): Promise<Outcome> {
    return this.editor.exclusive(async (): Promise<Outcome> => {
      if ((await this.prefix()) === undefined) return { status: 409, body: { error: "not-a-repo", message: "The checkout is not a git repository" } };
      const old = await this.git(["show", `HEAD:./${rel}`], { read: true });
      const oldBytes = old.code === 0 ? old.stdout : undefined;
      const newBytes = this.co.fs.readBytes?.(abs);
      if (oldBytes === undefined && newBytes === undefined) return { status: 404, body: { error: "Not found" } };
      const dto: GitDiffDto = { file: rel };
      if ((oldBytes?.length ?? 0) > MAX_DIFF_BYTES || (newBytes?.length ?? 0) > MAX_DIFF_BYTES) return { status: 200, body: { ...dto, tooLarge: true } };
      const text = (b: Uint8Array | undefined) => {
        if (b === undefined || b.includes(0)) return undefined;
        try {
          return new TextDecoder("utf-8", { fatal: true }).decode(b);
        } catch {
          return undefined;
        }
      };
      const o = text(oldBytes);
      const n = text(newBytes);
      if ((oldBytes !== undefined && o === undefined) || (newBytes !== undefined && n === undefined)) return { status: 200, body: { ...dto, binary: true } };
      if (o !== undefined) dto.old = o;
      if (n !== undefined) dto.new = n;
      return { status: 200, body: dto };
    });
  }

  start(body: unknown): Promise<Outcome> {
    if (!isObj(body) || !onlyKeys(body, ["ticket"]) || typeof body.ticket !== "string" || !TICKET.test(body.ticket))
      return Promise.resolve({ status: 400, body: { error: "Bad ticket: expected e.g. ABC-123" } });
    const branch = `feature/${body.ticket}`;
    return this.networkThen(
      async () => {
        await this.requireRepo();
        await this.must(["fetch", "--quiet", "origin"], { timeoutMs: NETWORK_MS });
      },
      () => this.switchTo(branch),
    );
  }

  /** Switches to `branch`, creating it from origin's default branch when missing. In the queue. */
  private switchTo(branch: string): Promise<Outcome> {
    return this.operation(async () => {
      await this.requireRepo();
      const def = await this.defaultBranch();
      // The branch before, for noteBranch (when no status was read yet).
      this.seenBranch ??= (await this.branch()) ?? "(detached HEAD)";
      const before = await this.headCommit();
      const exists = (await this.git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { read: true })).code === 0;
      if (exists) await this.must(["switch", branch]);
      else await this.must(["switch", "-c", branch, "--no-track", `refs/remotes/origin/${def}`]);
      const after = await this.headCommit();
      if (before !== undefined && after !== undefined && before !== after) {
        const files = await this.changedBetween(before, after);
        if (files.length > 0) this.opts.written(files);
      }
      return { status: 200, body: await this.statusNow() };
    });
  }

  async commit(body: unknown): Promise<Outcome> {
    let files: RelPath[];
    let message: string;
    let override: boolean;
    try {
      ({ files, message, override } = this.parseCommit(body));
    } catch (err) {
      if (err instanceof Answer) return err.outcome;
      throw err;
    }
    // The linters only read: they run outside the queue (they may take long), before the commit; the
    // commit refuses when a file changed meanwhile.
    const linted = this.hashFiles(files);
    if (!override) {
      let lint: LintResultDto;
      try {
        lint = await (this.opts.lint ?? (async () => NOT_CONFIGURED))(files);
      } catch (err) {
        // A crash of the linting itself is not a pass.
        this.opts.log(err);
        lint = { tools: NOT_CONFIGURED.tools.map((t) => ({ ...t, reason: "The linters failed to run" })), problems: [] };
      }
      if (lintBlocks(lint)) return { status: 422, body: { error: "lint", lint } };
    }
    return this.operation(async () => {
      await this.requireRepo();
      const now = this.hashFiles(files);
      const changed = files.filter((f) => now.get(f) !== linted.get(f));
      if (changed.length > 0)
        return { status: 409, body: { error: "changed-since-lint", message: "Files changed while they were linted; lint and commit again", files: changed } };
      // Files with staged changes before: their staging cannot be put back exactly after a failure.
      const cached = await this.git(["diff", "--cached", "--name-only", "-z", "--relative", "--", ...files], { read: true });
      const stagedBefore = new Set(cached.code === 0 ? cached.stdout.toString("utf8").split("\0") : files);
      await this.must(["add", "--", ...files]);
      const args = ["commit", "--quiet", `--message=${message}`, "--", ...files];
      const c = await this.git(args, { timeoutMs: COMMIT_MS });
      if (c.code !== 0) {
        // E.g. a hook refused: the files go back to unstaged, as they were (not those staged before).
        let message = this.failure(args, c, COMMIT_MS);
        const unstage = files.filter((f) => !stagedBefore.has(f));
        if (unstage.length > 0) {
          const r = await this.git(["restore", "--staged", "--", ...unstage]);
          message += r.code === 0 ? `\nNothing was committed; ${unstage.length === 1 ? "the file is" : `the ${unstage.length} files are`} unstaged again.` : `\nNothing was committed, and the files stay staged: ${this.failure(["restore"], r, LOCAL_MS)}`;
        }
        return { status: 409, body: { error: "git", message } };
      }
      const commit = await this.headCommit();
      return { status: 200, body: { commit } };
    });
  }

  /** SHA-256 of each file's bytes now ("" when missing). */
  private hashFiles(files: RelPath[]): Map<RelPath, string> {
    const out = new Map<RelPath, string>();
    for (const f of files) {
      const abs = this.checkedFile(f);
      const bytes = abs === undefined ? undefined : this.co.fs.readBytes?.(abs);
      out.set(f, bytes === undefined ? "" : sha256(bytes));
    }
    return out;
  }

  private parseCommit(body: unknown): { files: RelPath[]; message: string; override: boolean } {
    if (!isObj(body) || !onlyKeys(body, ["files", "message", "overrideLint"])) return bad("Bad request body");
    const { files, message, overrideLint } = body;
    if (overrideLint !== undefined && typeof overrideLint !== "boolean") return bad("Bad overrideLint");
    if (typeof message !== "string" || message.trim() === "" || message.length > MAX_MESSAGE || message.includes("\0"))
      return bad(`The commit message must be 1 to ${MAX_MESSAGE} characters`);
    if (!Array.isArray(files) || files.length === 0 || files.length > MAX_FILES) return bad("Bad files");
    const seen = new Set<string>();
    for (const f of files) {
      if (typeof f !== "string" || this.checkedFile(f) === undefined || seen.has(f)) return bad("Bad files");
      seen.add(f);
    }
    return { files: files as RelPath[], message, override: overrideLint === true };
  }

  /** The absolute path of a file git may touch: below a root, not inside a .git directory. */
  checkedFile(rel: string): string | undefined {
    const abs = toAbs(this.co, rel);
    if (abs === undefined || rel.split("/").some((s) => s.toLowerCase() === ".git")) return undefined;
    return abs;
  }

  push(body: unknown): Promise<Outcome> {
    if (body !== undefined && body !== null && (!isObj(body) || Object.keys(body).length > 0)) return Promise.resolve({ status: 400, body: { error: "Bad request body" } });
    return this.networkThen(async () => {
      await this.requireRepo();
      const { branch, def } = await this.featureBranch();
      await this.must(["push", "--quiet", "-u", "origin", `refs/heads/${branch}:refs/heads/${branch}`], { timeoutMs: NETWORK_MS });
      const url = await this.originUrl();
      const webUrl = url === undefined ? undefined : webUrlOf(url);
      const prUrl = webUrl === undefined ? undefined : prUrlOf(webUrl, def, branch);
      return { status: 200, body: { pushed: true, ...(prUrl !== undefined ? { prUrl } : {}) } };
    });
  }

  /**
   * Pushes the feature branch's commits directly onto origin's default branch, bypassing review. Where
   * pull requests are required (the default), this is the emergency path for a critical fix that cannot
   * wait, and it is logged on the server. The body must name the default branch ({ confirm: "<default>" }).
   * Never forced: git refuses unless it is a fast-forward.
   */
  pushDefault(body: unknown): Promise<Outcome> {
    if (!isObj(body) || !onlyKeys(body, ["confirm"]) || typeof body.confirm !== "string")
      return Promise.resolve({ status: 400, body: { error: "Bad request body" } });
    const { confirm } = body;
    return this.networkThen(async () => {
      await this.requireRepo();
      const { branch, def } = await this.featureBranch();
      if (confirm !== def)
        answer(400, { error: "Bad confirm", message: `To push directly to ${def}, confirm with the branch name "${def}"` });
      const head = await this.headCommit();
      await this.must(["push", "--quiet", "origin", `refs/heads/${branch}:refs/heads/${def}`], { timeoutMs: NETWORK_MS });
      if (this.settings.read().git.requirePullRequest)
        this.opts.log(`WARNING: emergency push without a pull request: ${branch} (${head ?? "?"}) pushed directly to origin/${def}`);
      return { status: 200, body: { pushed: true, branch: def } };
    });
  }

  /** The current branch when it is a feature/<TICKET> branch (and not the default); else answers 409. */
  private async featureBranch(): Promise<{ branch: string; def: string }> {
    const branch = await this.branch();
    const def = await this.defaultBranch();
    if (branch === undefined || !FEATURE.test(branch) || branch === def || branch === "main" || branch === "master")
      answer(409, { error: "not-feature-branch", message: "Only a feature/<TICKET> branch can be pushed; start a change first" });
    return { branch: branch!, def };
  }

  pr(body: unknown): Promise<Outcome> {
    if (!isObj(body) || !onlyKeys(body, ["title", "body"])) return Promise.resolve({ status: 400, body: { error: "Bad request body" } });
    const { title, body: text } = body;
    if (typeof title !== "string" || title.trim() === "" || title.length > MAX_TITLE || /[\0\r\n]/.test(title))
      return Promise.resolve({ status: 400, body: { error: "Bad title" } });
    if (typeof text !== "string" || text.length > MAX_BODY || text.includes("\0")) return Promise.resolve({ status: 400, body: { error: "Bad body" } });
    return this.networkThen(async () => {
      await this.requireRepo();
      const { branch, def } = await this.featureBranch();
      const url = await this.originUrl();
      const webUrl = url === undefined ? undefined : webUrlOf(url);
      const prUrl = webUrl === undefined ? undefined : prUrlOf(webUrl, def, branch);
      const unavailable = (): Outcome => ({ status: 409, body: { error: "gh-unavailable", ...(prUrl !== undefined ? { prUrl } : {}) } });
      if (webUrl === undefined) return unavailable();
      const gh = this.opts.gh ?? "gh";
      const host = new URL(webUrl).hostname;
      const auth = await runCommand(gh, ["auth", "status", `--hostname=${host}`], this.co.path, true, LOCAL_MS);
      if (auth.code !== 0) return unavailable();
      const args = ["pr", "create", `--head=${branch}`, `--base=${def}`, `--title=${title}`, `--body=${text}`];
      const r = await runCommand(gh, args, this.co.path, false, NETWORK_MS);
      if (r.code !== 0) return { status: 409, body: { error: "gh", message: this.failure(args, r, NETWORK_MS, "gh") } };
      const created = r.stdout
        .toString("utf8")
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => /^https:\/\/\S+$/.test(l))
        .at(-1);
      return created === undefined ? unavailable() : { status: 200, body: { prUrl: created } };
    });
  }

  /** The original path (checkout-relative, a file git may touch) of `rel` when it is a staged rename, else undefined. Call inside the queue. */
  private async renamedFrom(rel: RelPath): Promise<RelPath | undefined> {
    const prefix = await this.prefix();
    if (prefix === undefined) return undefined;
    const r = await this.git(["status", "--porcelain=v2", "-z", "--untracked-files=no"], { read: true });
    if (r.code !== 0) return undefined;
    const recs = r.stdout.toString("utf8").split("\0");
    for (let i = 0; i < recs.length; i++) {
      if (!recs[i].startsWith("2 ")) continue;
      const at = afterFields(recs[i], 9);
      const orig = recs[++i];
      if (at < 0 || orig === undefined || this.underRoots(prefix, recs[i - 1].slice(at)) !== rel || recs[i - 1][2] !== "R") continue;
      const from = this.underRoots(prefix, orig);
      return from !== undefined && this.checkedFile(from) !== undefined ? from : undefined;
    }
    return undefined;
  }

  discard(body: unknown): Promise<Outcome> {
    if (!isObj(body) || !onlyKeys(body, ["file", "confirm"]) || typeof body.file !== "string")
      return Promise.resolve({ status: 400, body: { error: "Bad request body" } });
    if (body.confirm !== "discard") return Promise.resolve({ status: 400, body: { error: 'Discarding needs confirm: "discard"' } });
    const rel = body.file;
    const abs = this.checkedFile(rel);
    if (abs === undefined) return Promise.resolve({ status: 400, body: { error: "Bad file path" } });
    return this.operation(async () => {
      await this.requireRepo();
      const out = await this.must(["status", "--porcelain=v2", "-z", "--untracked-files=all", "--", rel], { read: true });
      // The pathspec names one file: its record is the first (a rename's original path follows it).
      const mine = out.split("\0").find((r) => r !== "" && !r.startsWith("# "));
      if (mine === undefined) return { status: 409, body: { error: "no-changes", message: "The file has no changes" } };
      const untracked = mine.startsWith("? ");
      // Not in HEAD (added, intent-to-add, a rename's new name): restoring from HEAD would delete it for
      // good, so it is removed through the writer (undoable) and then unstaged.
      const inHead = !untracked && (await this.git(["cat-file", "-e", `HEAD:./${rel}`], { read: true })).code === 0;
      // A staged rename: its original path's deletion is discarded too (restored from HEAD).
      const from = inHead || untracked ? undefined : await this.renamedFrom(rel);
      if (!inHead) {
        const name = path.posix.basename(rel);
        const exists = this.co.fs.isFile(abs);
        if (exists) {
          if (!/\.(json|css)$/.test(name))
            return { status: 422, body: { error: "refused", file: rel, reason: "Only .json and .css files are removed here; remove this file yourself" } };
          // First the removal: when the writer refuses, the index is unchanged.
          const o = this.editor.removeFile(rel, `Discard ${name}`);
          if (o.status !== 200) return o;
        }
        if (!untracked) {
          const r = await this.git(["restore", "--staged", "--", rel]);
          if (r.code !== 0) {
            const note = exists ? "\nThe file was removed (Undo brings it back) but is still staged." : "";
            return { status: 409, body: { error: "git", message: this.failure(["restore"], r, LOCAL_MS) + note } };
          }
        }
        if (from !== undefined) {
          // The original's file was moved away; a file there now (made since) is left as it is.
          let there = true;
          try {
            fs.lstatSync(this.checkedFile(from)!);
          } catch {
            there = false;
          }
          await this.must(["restore", "--source=HEAD", "--staged", ...(there ? [] : ["--worktree"]), "--", from]);
          if (!there) this.opts.written([from]);
        }
      } else {
        await this.must(["restore", "--source=HEAD", "--staged", "--worktree", "--", rel]);
        this.opts.written([rel]);
      }
      return { status: 200, body: await this.statusNow() };
    });
  }
}

/** The /api/git routes. */
export function registerGitApi(app: FastifyInstance, git: GitService): void {
  const send = (reply: FastifyReply, o: Outcome) => reply.code(o.status).send(o.body);
  app.get("/api/git/status", async () => git.refresh());
  app.get("/api/git/diff", async (request, reply) => {
    const rel = (request.query as { file?: unknown }).file;
    const abs = typeof rel === "string" ? git.checkedFile(rel) : undefined;
    if (typeof rel !== "string" || abs === undefined) return reply.code(400).send({ error: "Bad file parameter" });
    return send(reply, await git.diff(rel, abs));
  });
  app.post("/api/git/start", async (request, reply) => send(reply, await git.start(request.body)));
  app.post("/api/git/commit", async (request, reply) => send(reply, await git.commit(request.body)));
  app.post("/api/git/push", async (request, reply) => send(reply, await git.push(request.body)));
  app.post("/api/git/push-default", async (request, reply) => send(reply, await git.pushDefault(request.body)));
  app.post("/api/git/pr", async (request, reply) => send(reply, await git.pr(request.body)));
  app.post("/api/git/discard", async (request, reply) => send(reply, await git.discard(request.body)));
}
