// The SmartMet Server the preview renders on (spec §6, §10). External (the usual case): the user's own
// server (--smartmet <url>, SLAYER_SMARTMET or the user configuration), health-checked, and with `conf`
// checked once reachable that it reads this checkout (rootcheck.ts: the only write to the checkout, a
// temporary hidden product). Managed (--managed-smartmet): a smartmetd child whose WMS and Dali roots are
// the checkout being edited, configured from the templates in ../smartmetd into a private temporary
// directory. Off: no preview.
import { spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { assetDir } from "./assets.js";
import type { RelPath, SmartmetStatusDto } from "./dto.js";
import { checkRoots, removeProbesSync, type RootCheckOptions } from "./rootcheck.js";

export type SmartmetConfig =
  | { mode: "off"; reason: string }
  /** conf: the checkout, to check that the server reads it (omitted: not checked) */
  | { mode: "external"; url: string; conf?: string }
  /** binary: --smartmetd (default: smartmetd on PATH, else /usr/sbin/smartmetd); engines: --smartmet-engines */
  | { mode: "managed"; conf: string; binary?: string; engines?: string };

export interface ManagerOptions {
  /** readiness poll interval and limit (default 500 ms, 60 s) */
  pollMs?: number;
  readyTimeoutMs?: number;
  /** external health check interval (default 10 s) */
  healthMs?: number;
  /** external: the root check's poll interval and limit */
  rootCheck?: RootCheckOptions;
  /** SIGTERM → SIGKILL grace (default 5 s) */
  killMs?: number;
  /** preloaded into the child when the file exists (default the grid engine); null: none */
  preload?: string | null;
  /** the child's environment (default process.env) */
  env?: NodeJS.ProcessEnv;
  /** run the child under `nice -n 10` (default: SLAYER_NICE=1) */
  nice?: boolean;
  /** the template directory (default packages/server/smartmetd) */
  templates?: string;
}

export const DEFAULT_PRELOAD = "/usr/share/smartmet/engines/grid.so";
export const FALLBACK_SMARTMETD = "/usr/sbin/smartmetd";
export const TEMPLATES = assetDir(path.dirname(fileURLToPath(import.meta.url)), "smartmetd", "../smartmetd");
/** The engine configurations --smartmet-engines may replace. */
export const ENGINES = ["querydata", "geonames", "contour", "gis", "avi"] as const;
const LOG_LINES = 40;
const ERROR_LINES = 20;
/** A longer line without a newline is cut here. */
const MAX_LINE = 8192;
const ERROR_LINE = /EXCEPTION|Failed|Error|error:|could not/;
const DB_ERROR = /could not translate host name|connection refused|Connection error|PostgreSQL connection|smartmet-test|:5444\b/i;
export const DB_HINT =
  "The generated engine configs use the FMI test database (smartmet-test:5444); give your own engine configs with --smartmet-engines <dir> or use --smartmet <url>.";
/** Set while the managed server is starting or ready. */
export const allInterfacesNote = (port: number) =>
  `smartmetd listens on all network interfaces (port ${port}); it has no option to bind 127.0.0.1 only. Use --no-smartmet or --smartmet <url> if that is a problem.`;
export const ROOTS_NOT_VERIFIED = "external: roots not verified";
export const ROOTS_CHECKING = "checking that the server reads this checkout (a hidden test layer, up to 2 min)";
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * Replaces `abs` as a whole path with `name`: followed by "/", the end, punctuation, or a "." that ends a
 * sentence; not when the name continues (a sibling such as `<abs>-old` or `<abs>.d`).
 */
export const redact = (abs: string, name: string) => {
  const re = new RegExp(`${escapeRegExp(abs)}(?=/|$|[^\\w.~+-]|\\.(?:$|[^\\w~+-]))`, "g");
  return (line: string) => line.replace(re, name);
};
/** smartmetd expands $(...) in configuration strings; such a path would change meaning. */
const SHELLISH = "$(";
const READY_PATH = "/wms?service=WMS&request=GetCapabilities&version=1.3.0";

function isExecutableFile(p: string): boolean {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

const isDir = (p: string) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** The smartmetd binary: `explicit` (a path, or a name looked up on PATH), else smartmetd on PATH, else `fallback`. */
export function findSmartmetd(explicit?: string, env: NodeJS.ProcessEnv = process.env, fallback = FALLBACK_SMARTMETD): string | undefined {
  const onPath = (name: string) =>
    (env.PATH ?? "")
      .split(path.delimiter)
      .filter((d) => d !== "")
      .map((d) => path.join(d, name))
      .find(isExecutableFile);
  if (explicit !== undefined) {
    if (explicit.includes("/")) return isExecutableFile(explicit) ? path.resolve(explicit) : undefined;
    return onPath(explicit);
  }
  return onPath("smartmetd") ?? (isExecutableFile(fallback) ? fallback : undefined);
}

/** The child's environment: `preload` added to LD_PRELOAD when the file exists (and is not there yet). */
export function childEnv(base: NodeJS.ProcessEnv, preload: string | null): NodeJS.ProcessEnv {
  const env = { ...base };
  if (preload === null || !fs.existsSync(preload)) return env;
  const have = (env.LD_PRELOAD ?? "").split(/[: ]/).filter((x) => x !== "");
  if (!have.includes(preload)) have.push(preload);
  env.LD_PRELOAD = have.join(":");
  return env;
}

/** A libconfig string literal's content. */
const libconfigString = (s: string) => s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");

function fillTemplate(templates: string, name: string, tokens: Record<string, string>): string {
  const inFile = path.join(templates, `${name}.in`);
  const text = fs.readFileSync(fs.existsSync(inFile) ? inFile : path.join(templates, name), "utf8");
  const unknown = [...text.matchAll(/@([A-Z_]+)@/g)].find((m) => !(m[1] in tokens));
  if (unknown !== undefined) throw new Error(`template ${name}: unknown token ${unknown[0]}`);
  return text.replace(/@([A-Z_]+)@/g, (_all, key: string) => libconfigString(tokens[key]));
}

/** The checkout's roots smartmetd serves: wms and dali, those that exist. */
export const smartmetRoots = (conf: string): RelPath[] => ["wms", "dali"].filter((r) => isDir(path.join(conf, r)));

/**
 * Writes the smartmetd configuration into `dir` (reactor.conf and the plugin and engine files, the
 * cache directory). A missing root points at an empty directory inside `dir`, since the plugin needs
 * both. Engine files found in `engines` are used in place instead of the generated ones.
 */
export function generateConfig(opts: { conf: string; dir: string; engines?: string; templates?: string }): { roots: RelPath[] } {
  const templates = opts.templates ?? TEMPLATES;
  const { conf, dir } = opts;
  const roots = smartmetRoots(conf);
  const cache = path.join(dir, "cache");
  fs.mkdirSync(cache, { recursive: true, mode: 0o700 });
  const root = (r: string) => {
    if (roots.includes(r)) return path.join(conf, r);
    const empty = path.join(dir, "empty", r);
    fs.mkdirSync(empty, { recursive: true, mode: 0o700 });
    return empty;
  };
  const tokens: Record<string, string> = {
    DALI_ROOT: root("dali"),
    WMS_ROOT: root("wms"),
    CACHE_DIR: cache,
    GIS_CRS_DIR: path.join(templates, "gis"),
  };
  for (const p of [...Object.values(tokens), opts.engines ?? ""]) {
    if (p.includes(SHELLISH)) throw new Error(`path ${p} contains '$(' which smartmetd would expand`);
  }
  const write = (name: string) => {
    const out = path.join(dir, `${name}.conf`);
    fs.writeFileSync(out, fillTemplate(templates, `${name}.conf`, tokens), { mode: 0o600 });
    return out;
  };
  const files: Record<string, string> = { WMS_CONF: write("wms") };
  for (const name of ENGINES) {
    const own = opts.engines !== undefined ? path.resolve(opts.engines, `${name}.conf`) : undefined;
    files[`${name.toUpperCase()}_CONF`] = own !== undefined && fs.existsSync(own) && fs.statSync(own).isFile() ? own : write(name);
  }
  fs.writeFileSync(path.join(dir, "reactor.conf"), fillTemplate(templates, "reactor.conf", { ...tokens, ...files }), { mode: 0o600 });
  return { roots };
}

/** A port free on 127.0.0.1 right now (listen on 0, read, close). */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class SmartmetManager {
  private readonly listeners = new Set<(s: SmartmetStatusDto) => void>();
  private current: SmartmetStatusDto;
  private child: ChildProcess | undefined;
  private exited: Promise<void> | undefined;
  private dir: string | undefined;
  private log: string[] = [];
  private errors: string[] = [];
  /** error lines seen after the server was ready (the reason of a later crash) */
  private lateErrors: string[] = [];
  private partial = { out: "", err: "" };
  /** bumped by stop(): a run's late events are ignored */
  private run = 0;
  private health: NodeJS.Timeout | undefined;
  private starting: Promise<void> | undefined;
  private restarting: Promise<void> | undefined;
  /** the running root check (external with conf) */
  private rootAbort: AbortController | undefined;

  constructor(
    private readonly cfg: SmartmetConfig,
    private readonly opts: ManagerOptions = {},
  ) {
    this.current =
      cfg.mode === "off"
        ? { mode: "off", state: "off", reason: cfg.reason }
        : cfg.mode === "external"
          ? { mode: "external", state: "starting", url: cfg.url.replace(/\/+$/, ""), ...(cfg.conf === undefined ? { reason: ROOTS_NOT_VERIFIED } : {}) }
          : { mode: "managed", state: "off" };
  }

  status(): SmartmetStatusDto {
    const s = { ...this.current };
    if (s.mode === "managed" && this.log.length > 0) s.log = [...this.log];
    if (s.mode === "managed" && this.errors.length > 0) s.errors = [...this.errors];
    return s;
  }

  /** The server to render on: managed only while ready; external always (it may come back). */
  baseUrl(): string | undefined {
    if (this.current.mode === "external") return this.current.url;
    return this.current.mode === "managed" && this.current.state === "ready" ? this.current.url : undefined;
  }

  /** Whether this is a managed server (restart applies), also while it is off or exited. */
  managed(): boolean {
    return this.cfg.mode === "managed";
  }

  /** The generated configuration directory of the running child (tests). */
  configDir(): string | undefined {
    return this.dir;
  }

  onChange(listener: (s: SmartmetStatusDto) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** Starts the server (or the external health check); resolves once it is ready, exited or off. */
  start(): Promise<void> {
    // Already running (or checking): nothing to do; restart() replaces a running child.
    if (this.starting === undefined && (this.health !== undefined || this.running())) return Promise.resolve();
    this.starting ??= this.doStart().finally(() => (this.starting = undefined));
    return this.starting;
  }

  /** Stops and starts again; a restart requested while one runs joins it (one child). */
  restart(): Promise<void> {
    this.restarting ??= (async () => {
      await this.stop();
      await this.start();
    })().finally(() => (this.restarting = undefined));
    return this.restarting;
  }

  /** Stops the child (SIGTERM, then SIGKILL after killMs) and removes the temporary directory. */
  async stop(): Promise<void> {
    this.run++;
    clearInterval(this.health);
    this.health = undefined;
    this.rootAbort?.abort();
    this.rootAbort = undefined;
    const child = this.child;
    if (child !== undefined && this.exited !== undefined) {
      const exited = this.exited;
      if (this.running()) {
        child.kill("SIGTERM");
        const done = await Promise.race([exited.then(() => true), sleep(this.opts.killMs ?? 5000).then(() => false)]);
        if (!done) {
          child.kill("SIGKILL");
          await Promise.race([exited, sleep(5000)]);
        }
      }
    }
    this.child = undefined;
    this.exited = undefined;
    this.removeDir();
    if (this.cfg.mode === "managed" && this.current.mode === "managed" && this.current.state !== "off") {
      this.set({ mode: "managed", state: "off", reason: "stopped" });
    }
    await this.starting?.catch(() => undefined);
  }

  /** On process exit: SIGKILL the child and remove the temporary directory, synchronously. */
  killSync(): void {
    this.run++;
    clearInterval(this.health);
    this.rootAbort?.abort();
    removeProbesSync();
    const pid = this.child?.pid;
    if (pid !== undefined && this.running()) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already gone
      }
    }
    this.removeDir();
  }

  private running(): boolean {
    return this.child !== undefined && this.child.exitCode === null && this.child.signalCode === null;
  }

  private removeDir(): void {
    if (this.dir === undefined) return;
    fs.rmSync(this.dir, { recursive: true, force: true });
    this.dir = undefined;
  }

  private set(s: SmartmetStatusDto): void {
    this.current = s;
    const snapshot = this.status();
    for (const fn of this.listeners) {
      try {
        fn(snapshot);
      } catch {
        // a listener's failure is its own
      }
    }
  }

  private async doStart(): Promise<void> {
    if (this.cfg.mode === "off") return this.set({ ...this.current });
    if (this.cfg.mode === "external") return this.startExternal(this.current.url!);
    try {
      await this.startManaged(this.cfg);
    } catch (err) {
      // Never rejects: an unexpected failure is reported like an exit.
      this.child?.kill("SIGKILL");
      this.removeDir();
      this.set({ mode: "managed", state: "exited", reason: `cannot start smartmetd: ${(err as Error).message}` });
    }
  }

  private async startExternal(url: string): Promise<void> {
    const run = this.run;
    const check = async () => {
      let ok = false;
      try {
        await fetch(`${url}/`, { signal: AbortSignal.timeout(5000), redirect: "manual" }).then((r) => r.body?.cancel());
        ok = true;
      } catch {
        ok = false;
      }
      if (run !== this.run) return;
      const state = ok ? "ready" : "unreachable";
      if (this.current.state === state) return;
      if (state === "unreachable") this.rootAbort?.abort(); // checked again when it is back
      this.set({ ...this.current, state });
      const conf = this.cfg.mode === "external" ? this.cfg.conf : undefined;
      if (state === "ready" && conf !== undefined) this.checkRoots(url, conf);
    };
    await check();
    if (run !== this.run) return;
    this.health = setInterval(() => void check(), this.opts.healthMs ?? 10_000);
    this.health.unref();
  }

  /** Checks that the external server reads `conf`; the result goes to `rootCheck` and `reason`. */
  private checkRoots(url: string, conf: string): void {
    this.rootAbort?.abort();
    const ac = new AbortController();
    this.rootAbort = ac;
    const { reason: _old, ...rest } = this.current;
    this.set({ ...rest, rootCheck: "checking", reason: ROOTS_CHECKING });
    void checkRoots(url, conf, ac.signal, this.opts.rootCheck).then((r) => {
      if (ac.signal.aborted || this.rootAbort !== ac) return;
      this.rootAbort = undefined;
      const { reason: _r, ...now } = this.current;
      this.set(r.result === "verified" ? { ...now, rootCheck: "verified" } : { ...now, rootCheck: r.result, reason: r.reason });
    });
  }

  private async startManaged(cfg: Extract<SmartmetConfig, { mode: "managed" }>): Promise<void> {
    const binary = findSmartmetd(cfg.binary, this.opts.env ?? process.env);
    if (binary === undefined) {
      const where = cfg.binary !== undefined ? `at ${cfg.binary}` : `on PATH or at ${FALLBACK_SMARTMETD}`;
      return this.set({ mode: "off", state: "off", reason: `smartmetd not found ${where} (install smartmet-server or pass --smartmetd <path>)` });
    }
    if (smartmetRoots(cfg.conf).length === 0) {
      return this.set({ mode: "off", state: "off", reason: "the checkout has no wms/ or dali/ root" });
    }
    const tmp = os.tmpdir();
    const templates = this.opts.templates ?? TEMPLATES;
    for (const p of [cfg.conf, cfg.engines, templates, tmp]) {
      if (p?.includes(SHELLISH)) return this.set({ mode: "off", state: "off", reason: `path ${p} contains '$(' which smartmetd would expand` });
    }
    const real = (p: string) => {
      try {
        return fs.realpathSync.native(p);
      } catch {
        return path.resolve(p);
      }
    };
    const inside = path.relative(real(cfg.conf), real(tmp));
    if (!inside.startsWith("..") && !path.isAbsolute(inside)) {
      return this.set({ mode: "off", state: "off", reason: `the temporary directory ${tmp} is inside the checkout; set TMPDIR elsewhere` });
    }
    const run = this.run;
    this.removeDir(); // a previous run that exited by itself
    const dir = fs.mkdtempSync(path.join(tmp, "smartmet-layer-editor-smartmetd-"));
    fs.chmodSync(dir, 0o700);
    this.dir = dir;
    if (dir.includes(SHELLISH)) {
      this.removeDir();
      return this.set({ mode: "off", state: "off", reason: `path ${dir} contains '$(' which smartmetd would expand` });
    }
    let roots: RelPath[];
    let port: number;
    try {
      ({ roots } = generateConfig({ conf: cfg.conf, dir, ...(cfg.engines !== undefined ? { engines: cfg.engines } : {}), ...(this.opts.templates !== undefined ? { templates: this.opts.templates } : {}) }));
      port = await freePort();
    } catch (err) {
      this.removeDir();
      return this.set({ mode: "managed", state: "exited", reason: `cannot configure smartmetd: ${(err as Error).message}` });
    }
    if (run !== this.run) return;
    const url = `http://127.0.0.1:${port}`;
    const args = ["--configfile", path.join(dir, "reactor.conf"), "--port", String(port)];
    const nice = this.opts.nice ?? process.env.SLAYER_NICE === "1";
    const env = childEnv(this.opts.env ?? process.env, this.opts.preload === undefined ? DEFAULT_PRELOAD : this.opts.preload);
    this.log = [];
    this.errors = [];
    this.lateErrors = [];
    let ready = false;
    this.partial = { out: "", err: "" };
    const child = spawn(nice ? "nice" : binary, nice ? ["-n", "10", binary, ...args] : args, {
      cwd: cfg.engines ?? dir,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.child = child;
    const hideConf = redact(cfg.conf, "<checkout>");
    const hideDir = redact(dir, "<config>");
    const sanitize = (line: string) => hideDir(hideConf(line.replace(ANSI, "")));
    const add = (raw: string) => {
      const line = sanitize(raw);
      this.log.push(line);
      if (this.log.length > LOG_LINES) this.log.splice(0, this.log.length - LOG_LINES);
      if (ERROR_LINE.test(line)) {
        pin(this.errors, line.trim());
        if (ready) pin(this.lateErrors, line.trim());
      }
    };
    const take = (key: "out" | "err", chunk: Buffer, end = false) => {
      const text = this.partial[key] + chunk.toString("utf8");
      const lines = text.split(/\r?\n/);
      let rest = end ? "" : lines.pop()!;
      while (rest.length > MAX_LINE) {
        lines.push(rest.slice(0, MAX_LINE));
        rest = rest.slice(MAX_LINE);
      }
      this.partial[key] = rest;
      for (const l of lines) {
        if (l === "" && end) continue;
        for (let i = 0; i === 0 || i < l.length; i += MAX_LINE) add(l.slice(i, i + MAX_LINE));
      }
    };
    child.stdout!.on("data", (d: Buffer) => take("out", d));
    child.stderr!.on("data", (d: Buffer) => take("err", d));
    let spawnError: Error | undefined;
    const exited = new Promise<void>((resolve) => {
      child.once("error", (err) => {
        spawnError = err;
        if (child.pid === undefined) resolve();
      });
      child.once("close", () => resolve());
    });
    this.exited = exited;
    const base = { mode: "managed" as const, url, roots, ...(child.pid !== undefined ? { pid: child.pid } : {}) };
    const note = allInterfacesNote(port);
    this.set({ ...base, state: "starting", note });

    // Exit: reported whenever it happens (during startup or later), unless stop() asked for it.
    void exited.then(() => {
      if (run !== this.run) return;
      take("out", Buffer.alloc(0), true);
      take("err", Buffer.alloc(0), true);
      const reason = withHint(
        spawnError !== undefined
          ? sanitize(spawnError.message)
          : (this.current.reason ??
              firstError(ready ? this.lateErrors : this.errors) ??
              (child.signalCode !== null
                ? `killed by ${child.signalCode}`
                : `exited with code ${child.exitCode}${ready ? "" : " before it was ready"}`)),
      );
      this.set({ ...base, state: "exited", exitCode: child.exitCode, ...(reason !== undefined ? { reason } : {}) });
    });

    // Readiness: the WMS GetCapabilities answers 200 (with only a Dali root: /dali answers at all).
    const readyUrl = roots.includes("wms") ? `${url}${READY_PATH}` : `${url}/dali`;
    const deadline = Date.now() + (this.opts.readyTimeoutMs ?? 60_000);
    let gone = false;
    void exited.then(() => (gone = true));
    while (run === this.run && !gone) {
      try {
        const r = await fetch(readyUrl, { signal: AbortSignal.timeout(5000) });
        await r.body?.cancel();
        if (r.status === 200 || !roots.includes("wms")) {
          if (run === this.run && !gone) {
            ready = true;
            this.set({ ...base, state: "ready", note });
          }
          return;
        }
      } catch {
        // not listening yet
      }
      if (Date.now() >= deadline) {
        const seconds = Math.round((this.opts.readyTimeoutMs ?? 60_000) / 1000);
        this.current = { ...this.current, reason: `not ready within ${seconds} s` };
        child.kill("SIGKILL");
        await exited;
        return;
      }
      await Promise.race([sleep(this.opts.pollMs ?? 500), exited]);
    }
    // Exited during startup (its report runs first: registered before this wait), or stopped.
    await exited;
  }
}

/** The reason with the database hint when it is about the database. */
function withHint(reason: string | undefined): string | undefined {
  return reason !== undefined && DB_ERROR.test(reason) ? `${reason}. ${DB_HINT}` : reason;
}

/** Adds an error line: the first ERROR_LINES distinct ones, and always the first database one. */
function pin(list: string[], line: string): void {
  if (list.includes(line)) return;
  if (list.length < ERROR_LINES || (DB_ERROR.test(line) && !list.some((l) => DB_ERROR.test(l)))) list.push(line);
}

/** The line that explains a failure best: a database one, else the first. */
function firstError(list: string[]): string | undefined {
  return list.find((l) => DB_ERROR.test(l)) ?? list[0];
}
