// The one place that starts child processes (git, gh and the linters): no shell, a fixed command and
// argument list, its own process group (no terminal), a timeout that kills the group, an output cap,
// and optionally a lower priority. It writes no file.
import { spawn } from "node:child_process";
import * as os from "node:os";

export interface RunResult {
  /** exit code; null when it did not run or was killed */
  code: number | null;
  stdout: Buffer;
  stderr: string;
  timedOut: boolean;
  /** spawn error code (ENOENT: not installed) */
  spawnError?: string;
}

export interface RunOptions {
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  /** output (stdout and stderr together) above this many bytes kills the process group (default 64 MiB) */
  maxOutput?: number;
  /** run at a lower priority (the linters) */
  nice?: boolean;
}

const MAX_OUTPUT = 64 * 1024 * 1024;

/** Runs `cmd args` without a shell in its own process group; kills the group on timeout. */
export function runProcess(cmd: string, args: string[], cwd: string, opts: RunOptions): Promise<RunResult> {
  const { timeoutMs } = opts;
  const maxOutput = opts.maxOutput ?? MAX_OUTPUT;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { cwd, env: opts.env, stdio: ["ignore", "pipe", "pipe"], detached: true, shell: false });
    } catch (err) {
      resolve({ code: null, stdout: Buffer.alloc(0), stderr: "", timedOut: false, spawnError: (err as NodeJS.ErrnoException).code ?? "EUNKNOWN" });
      return;
    }
    const pid = child.pid;
    if (opts.nice === true && pid !== undefined) {
      try {
        os.setPriority(pid, 10);
      } catch {
        // best effort
      }
    }
    const out: Buffer[] = [];
    const errs: Buffer[] = [];
    let size = 0;
    let timedOut = false;
    let spawnError: string | undefined;
    const killGroup = () => {
      if (pid === undefined) return;
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        // already gone
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup();
    }, timeoutMs);
    const collect = (into: Buffer[]) => (b: Buffer) => {
      size += b.length;
      if (size > maxOutput) killGroup();
      else into.push(b);
    };
    child.stdout.on("data", collect(out));
    child.stderr.on("data", collect(errs));
    child.on("error", (err: NodeJS.ErrnoException) => {
      spawnError = err.code ?? "EUNKNOWN";
    });
    let exitCode: number | null = null;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({ code: spawnError !== undefined ? null : exitCode, stdout: Buffer.concat(out), stderr: Buffer.concat(errs).toString("utf8"), timedOut, ...(spawnError !== undefined ? { spawnError } : {}) });
    };
    // A helper git starts (e.g. git-credential-cache's daemon) may keep the pipes open after git exits:
    // the answer does not wait for it, and it is never killed (the timer stops when git exits).
    child.on("exit", (code) => {
      exitCode = code;
      clearTimeout(timer);
      setTimeout(finish, 1000).unref();
    });
    child.on("close", (code) => {
      exitCode = code;
      finish();
    });
  });
}

