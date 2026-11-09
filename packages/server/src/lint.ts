// The repository's linters (spec §7.1.2), run on an explicit list of files with the checkout's own
// tools: eslint (.json, .jsonc), stylelint (.css), xmllint and the Nu HTML checker (vnu) for the other
// files below the roots, as validate-xml.sh and validate-svg.sh do. Linters run through run.ts: no
// shell, cwd = the checkout, 120 s timeout, low priority, one run at a time. A tool that is missing
// is reported as not available (`reason`), never as a pass; a tool that is not needed for these files
// is listed with ran: false and no reason. The checkout is never written: vnu's wrapped SVG copies
// (see wrapSvg) go to a temporary directory.
//
// Scope: only files below the checkout's roots (wms, dali, csection) are linted, because the editor can
// neither edit nor commit elsewhere: validate-xml.sh and validate-svg.sh also scan resources/, which
// the editor does not lint. Files ending .jsonc go to eslint only (validate-*.sh skip .json but
// validate-svg.sh would wrap .jsonc as SVG; here they are not XML).
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { FastifyInstance, FastifyReply } from "fastify";
import type { Checkout } from "@smartmet-layer-editor/core";
import type { LintResultDto, RelPath } from "./dto.js";
import { toAbs } from "./paths.js";
import { runProcess, type RunResult } from "./run.js";
import { redact } from "./smartmetd.js";
import type { GitService } from "./git.js";
import { MAX_PLANNED_FILES, Serial } from "./write.js";

type Problem = LintResultDto["problems"][number];
type ToolName = LintResultDto["tools"][number]["name"];

const TIMEOUT_MS = 120_000;
const MAX_OUTPUT = 32 * 1024 * 1024;
/** As many files as one refactoring may write, so its commit handoff is accepted. */
const MAX_FILES = MAX_PLANNED_FILES;
const CHUNK = 100;
const MAX_REASON = 300;
/** The lines vnu sees before the fragment: the XML declaration and the <svg> start tag. */
const WRAP_LINES = 2;
const VNU_JAR = "node_modules/vnu-jar/build/dist/vnu.jar";

/** One lint run at a time, whoever asks (a commit, the lint view). */
const queue = new Serial();

/** The tools' environment: the user's, without colour. */
function env(): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0", LC_ALL: "C.UTF-8" };
  return e;
}

const run = (cmd: string, args: string[], cwd: string): Promise<RunResult> =>
  runProcess(cmd, args, cwd, { env: env(), timeoutMs: TIMEOUT_MS, maxOutput: MAX_OUTPUT, nice: true });

const isFile = (abs: string): boolean => {
  try {
    return fs.lstatSync(abs).isFile();
  } catch {
    return false;
  }
};

/** A file the tool's path leads to (node_modules/.bin entries are symlinks). */
const exists = (abs: string): boolean => {
  try {
    return fs.statSync(abs).isFile();
  } catch {
    return false;
  }
};

/** Parses JSON, or undefined. */
function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 1 ? Math.floor(v) : undefined);

/** A problem with only the fields that are known. */
function problem(file: RelPath, tool: string, severity: Problem["severity"], message: string, line?: number, column?: number, rule?: string): Problem {
  return { file, ...(line !== undefined ? { line } : {}), ...(column !== undefined ? { column } : {}), severity, ...(rule !== undefined && rule !== "" ? { rule } : {}), message, tool };
}

/** Why a run produced nothing usable: its first lines of output, shortened. */
function crashReason(name: string, r: RunResult, hide: (s: string) => string): string {
  if (r.spawnError !== undefined) return `${name} could not be started (${r.spawnError})`;
  if (r.timedOut) return `${name} timed out after ${TIMEOUT_MS / 1000} s`;
  const text = hide((r.stderr.trim() !== "" ? r.stderr : r.stdout.toString("utf8")).trim()).replace(/\s+/g, " ").slice(0, MAX_REASON);
  const how = r.code === null ? "was killed" : `failed (exit ${r.code})`;
  return text === "" ? `${name} ${how}` : `${name} ${how}: ${text}`;
}

/** The part of `file` below `base`, or undefined. */
function below(base: string, file: string): string | undefined {
  const rel = path.relative(base, file);
  return rel === "" || rel.startsWith("..") || path.isAbsolute(rel) ? undefined : rel.split(path.sep).join("/");
}

// ---------------------------------------------------------------------------------------------
// Parsers

interface Parsed {
  problems: Problem[];
  /** the files the tool reported on (a requested file missing here was not linted) */
  files: Set<string>;
}

function parseEslint(text: string, root: string): Parsed | undefined {
  const data = json(text);
  if (!Array.isArray(data)) return undefined;
  const out: Problem[] = [];
  const seen = new Set<string>();
  for (const f of data as { filePath?: unknown; messages?: unknown }[]) {
    const file = typeof f?.filePath === "string" ? below(root, f.filePath) : undefined;
    if (file === undefined || !Array.isArray(f.messages)) continue;
    seen.add(file);
    for (const m of f.messages as Record<string, unknown>[]) {
      out.push(problem(file, "eslint", m.severity === 2 || m.fatal === true ? "error" : "warning", String(m.message ?? ""), num(m.line), num(m.column), typeof m.ruleId === "string" ? m.ruleId : undefined));
    }
  }
  return { problems: out, files: seen };
}

function parseStylelint(text: string, root: string): Parsed | undefined {
  const data = json(text);
  if (!Array.isArray(data)) return undefined;
  const out: Problem[] = [];
  const seen = new Set<string>();
  for (const f of data as { source?: unknown; warnings?: unknown }[]) {
    const file = typeof f?.source === "string" ? below(root, f.source) : undefined;
    if (file === undefined) continue;
    seen.add(file);
    for (const w of (Array.isArray(f.warnings) ? f.warnings : []) as Record<string, unknown>[]) {
      out.push(problem(file, "stylelint", w.severity === "warning" ? "warning" : "error", String(w.text ?? ""), num(w.line), num(w.column), typeof w.rule === "string" ? w.rule : undefined));
    }
  }
  return { problems: out, files: seen };
}

/** xmllint's stderr: `file:LINE: type : message`, then the source line and a caret line. */
export function parseXmllint(text: string, file: RelPath): Problem[] {
  const lines = text.split("\n");
  const out: Problem[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^.+?:(\d+): ([^:]*?) : (.*)$/.exec(lines[i]);
    if (m === null) continue;
    // The caret line is the first line below that consists of spaces and one ^.
    let column: number | undefined;
    for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
      const caret = /^(\s*)\^\s*$/.exec(lines[j]);
      if (caret !== null) {
        column = caret[1].length + 1;
        break;
      }
    }
    out.push(problem(file, "xmllint", /warning/i.test(m[2]) ? "warning" : "error", `${m[2]}: ${m[3]}`, num(Number(m[1])), column));
  }
  if (out.length === 0 && text.trim() !== "") out.push(problem(file, "xmllint", "error", text.trim().split("\n")[0].slice(0, MAX_REASON)));
  return out;
}

/**
 * vnu's JSON (`--format json`): messages about the wrapped copies below `wrapped`, mapped back to the
 * fragments. undefined (the run is a failure, not a pass) when it is not JSON, or holds an error that
 * is not about a wrapped file (a non-document error: the checker itself failed) . A message on a
 * wrapper line (the XML declaration or <svg>) belongs to its file without a line.
 */
export function parseVnu(text: string, wrapped: string): Problem[] | undefined {
  const data = json(text) as { messages?: unknown } | undefined;
  if (typeof data !== "object" || data === null || !Array.isArray(data.messages)) return undefined;
  const out: Problem[] = [];
  for (const m of data.messages as Record<string, unknown>[]) {
    const severity: Problem["severity"] | undefined = m.type === "error" || m.type === "non-document-error" ? "error" : m.type === "info" && m.subType === "warning" ? "warning" : undefined;
    if (severity === undefined) continue;
    let file: string | undefined;
    if (typeof m.url === "string") {
      const abs = m.url.startsWith("file:") ? decodeURIComponent(m.url.slice("file:".length)).replace(/^\/\//, "") : undefined;
      const rel = abs === undefined ? undefined : below(wrapped, abs);
      file = rel?.endsWith(".svg") ? rel.slice(0, -".svg".length) : undefined;
    }
    // A message that cannot be tied to a file must not vanish: the run failed.
    if (file === undefined || m.type === "non-document-error") return undefined;
    const raw = num(m.firstLine) ?? num(m.lastLine);
    const line = raw === undefined ? undefined : raw - WRAP_LINES;
    out.push(problem(file, "vnu", severity, String(m.message ?? ""), line !== undefined && line >= 1 ? line : undefined, line !== undefined && line >= 1 ? num(m.firstColumn) : undefined));
  }
  return out;
}

/** validate-svg.sh's wrapping, byte for byte: the fragment between the XML declaration plus <svg> and `</svg>\n`. */
export function wrapSvg(fragment: Buffer): Buffer {
  return Buffer.concat([Buffer.from('<?xml version="1.0" encoding="utf-8"?>\n<svg xmlns="http://www.w3.org/2000/svg">\n'), fragment, Buffer.from("</svg>\n")]);
}

// ---------------------------------------------------------------------------------------------

/** Which tool handles a file below a root: eslint, stylelint, or the XML and SVG checks (validate-xml.sh's set). */
function classify(rel: string): "eslint" | "stylelint" | "xml" | undefined {
  const name = rel.slice(rel.lastIndexOf("/") + 1);
  if (name.startsWith(".") || name === "LICENSE") return undefined;
  if (name.endsWith(".json") || name.endsWith(".jsonc")) return "eslint";
  if (name.endsWith(".css")) return "stylelint";
  return "xml";
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Lints `files` (checkout-relative; files outside the roots, missing or not regular files are skipped).
 * Never throws for a tool's failure: that is the tool's `reason`.
 */
export function lintFiles(co: Checkout, files: RelPath[]): Promise<LintResultDto> {
  return queue.run(() => lintNow(co, files));
}

async function lintNow(co: Checkout, files: RelPath[]): Promise<LintResultDto> {
  const hide = redact(co.path, "<checkout>");
  const wanted: Record<"eslint" | "stylelint" | "xml", RelPath[]> = { eslint: [], stylelint: [], xml: [] };
  for (const rel of new Set(files)) {
    const abs = toAbs(co, rel);
    const kind = abs === undefined ? undefined : classify(rel);
    if (abs !== undefined && kind !== undefined && isFile(abs)) wanted[kind].push(rel);
  }
  const tools: LintResultDto["tools"] = [];
  const problems: Problem[] = [];
  const bin = (name: string) => path.join(co.path, "node_modules/.bin", name);

  /** eslint and stylelint: JSON on stdout (stylelint: or stderr), exit codes 0/1/2 are results. */
  const nodeTool = async (name: "eslint" | "stylelint", list: RelPath[], args: string[], parse: (text: string, root: string) => Parsed | undefined) => {
    const exe = bin(name);
    if (list.length === 0) {
      tools.push({ name, available: exists(exe), ran: false });
      return;
    }
    if (!exists(exe)) {
      tools.push({ name, available: false, ran: false, reason: `${name} is not available: node_modules/.bin/${name} is missing (run npm install in the checkout)` });
      return;
    }
    const found: Problem[] = [];
    for (const part of chunks(list, CHUNK)) {
      const r = await runProcess(exe, [...args, "--", ...part], co.path, { env: env(), timeoutMs: TIMEOUT_MS, maxOutput: MAX_OUTPUT, nice: true });
      const parsed =
        r.spawnError === undefined && !r.timedOut && r.code !== null && r.code <= 2
          ? (parse(r.stdout.toString("utf8"), co.path) ?? parse(r.stderr, co.path))
          : undefined;
      // Exit 2 with no JSON is a crash (a broken configuration); exit 1 (eslint) or 2 (stylelint) with JSON are results.
      if (parsed === undefined) {
        tools.push({ name, available: true, ran: false, reason: crashReason(name, r, hide) });
        return;
      }
      // Every requested file must be in the answer: a file the tool did not report on was not linted.
      const missing = part.filter((f) => !parsed.files.has(f));
      if (missing.length > 0) {
        tools.push({ name, available: true, ran: false, reason: `${name} gave no result for ${missing.length} of the requested files (e.g. ${missing[0]})` });
        return;
      }
      found.push(...parsed.problems);
    }
    problems.push(...found);
    tools.push({ name, available: true, ran: true });
  };

  await nodeTool("eslint", wanted.eslint, ["--format", "json", "--ext", ".json,.jsonc"], parseEslint);
  await nodeTool("stylelint", wanted.stylelint, ["--formatter", "json"], parseStylelint);

  // xmllint, one file at a time (as validate-xml.sh).
  if (wanted.xml.length === 0) {
    // Not needed: listed as available only when it is installed.
    const v = await run("xmllint", ["--version"], co.path);
    tools.push({ name: "xmllint", available: v.spawnError === undefined && v.code === 0, ran: false });
  } else {
    let reason: string | undefined;
    let available = true;
    const found: Problem[] = [];
    for (const rel of wanted.xml) {
      const r = await run("xmllint", ["--noout", rel], co.path);
      if (r.spawnError !== undefined) {
        available = r.spawnError !== "ENOENT";
        reason = r.spawnError === "ENOENT" ? "xmllint is not available: it is not installed" : crashReason("xmllint", r, hide);
        break;
      }
      if (r.timedOut || r.code === null) {
        reason = crashReason("xmllint", r, hide);
        break;
      }
      if (r.code !== 0) {
        const mine = parseXmllint(hide(r.stderr), rel);
        found.push(...(mine.length > 0 ? mine : [problem(rel, "xmllint", "error", `xmllint failed: exit ${r.code}`)]));
      }
    }
    if (reason === undefined) {
      problems.push(...found);
      tools.push({ name: "xmllint", available, ran: true });
    } else tools.push({ name: "xmllint", available, ran: false, reason });
  }

  // vnu on wrapped copies in a temporary directory.
  const jar = path.join(co.path, VNU_JAR);
  if (wanted.xml.length === 0) tools.push({ name: "vnu", available: exists(jar), ran: false });
  else if (!exists(jar)) tools.push({ name: "vnu", available: false, ran: false, reason: `vnu is not available: ${VNU_JAR} is missing (run npm install in the checkout)` });
  else {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "smartmet-layer-editor-vnu-"));
    try {
      const wrapped = fs.realpathSync.native(tmp);
      for (const rel of wanted.xml) {
        const dest = path.join(wrapped, `${rel}.svg`);
        const wrappedText = wrapSvg(fs.readFileSync(path.join(co.path, rel)));
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, wrappedText);
      }
      const r = await run("java", ["-jar", jar, "--svg", "--format", "json", wrapped], co.path);
      if (r.spawnError === "ENOENT") tools.push({ name: "vnu", available: false, ran: false, reason: "vnu is not available: java is not installed" });
      else {
        // vnu writes its JSON to stderr (older versions: stdout); exit 1 means it found errors.
        const parsed = r.spawnError === undefined && !r.timedOut && r.code !== null && r.code <= 1 ? (parseVnu(r.stderr, wrapped) ?? parseVnu(r.stdout.toString("utf8"), wrapped)) : undefined;
        if (parsed === undefined) tools.push({ name: "vnu", available: true, ran: false, reason: crashReason("vnu", r, (s) => hide(s).split(wrapped).join("<tmp>")) });
        else {
          problems.push(...parsed);
          tools.push({ name: "vnu", available: true, ran: true });
        }
      }
    } catch (err) {
      // E.g. a fragment that cannot be read: vnu did not check it, which is not a pass.
      tools.push({ name: "vnu", available: true, ran: false, reason: hide(`vnu could not prepare its input: ${(err as NodeJS.ErrnoException).code ?? "error"}`) });
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }

  const order: ToolName[] = ["eslint", "stylelint", "xmllint", "vnu"];
  tools.sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
  problems.sort((a, b) => a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0));
  return { tools, problems };
}

// ---------------------------------------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** POST /api/lint { files } and GET /api/lint/changed (the files changed in git status). */
export function registerLintApi(app: FastifyInstance, co: Checkout, git: GitService): void {
  const send = (reply: FastifyReply, status: number, body: unknown) => reply.code(status).send(body);
  app.post("/api/lint", async (request, reply) => {
    const b = request.body;
    if (!isObj(b) || Object.keys(b).some((k) => k !== "files") || !Array.isArray(b.files) || b.files.length > MAX_FILES || !b.files.every((f) => typeof f === "string" && toAbs(co, f) !== undefined))
      return send(reply, 400, { error: "Bad request: files must be a list of checkout paths" });
    return lintFiles(co, b.files as string[]);
  });
  app.get("/api/lint/changed", async (_request, reply) => {
    const s = await git.refresh();
    if (!s.isRepo) return send(reply, 409, { error: "not-a-repo", message: "The checkout is not a git repository" });
    return lintFiles(co, s.changed.filter((c) => c.status !== "deleted").map((c) => c.file).slice(0, MAX_FILES));
  });
}
