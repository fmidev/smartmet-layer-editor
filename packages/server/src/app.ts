// The Fastify application: request security, the API over one checkout, and
// optionally the UI's static files.
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import * as fs from "node:fs";
import * as path from "node:path";
import { openCheckout } from "@smartmet-layer-editor/core";
import { registerApi } from "./api.js";
import type { RelPath } from "./dto.js";
import { GitService, type LintHook } from "./git.js";
import { lintFiles } from "./lint.js";
import type { PreviewOptions } from "./preview.js";
import type { RefactorOptions } from "./refactor.js";
import { confinedFs } from "./confine.js";
import { registerReferenceApi } from "./references.js";
import { registerRegionApi, type RegionSource } from "./regions.js";
import { securityHook } from "./security.js";
import { SmartmetManager } from "./smartmetd.js";
import { CheckoutState } from "./state.js";
import { Editor } from "./write.js";

export interface AppOptions {
  /** the checkout directory (realpath'd) */
  conf: string;
  token: string;
  /** the port the server listens on (for the Host check) */
  port: () => number;
  /** directory of the built UI, served at / */
  uiDir?: string;
  /** watch the checkout for changes (default true) */
  watch?: boolean;
  /** passed to buildCheckoutIndex (ruling R1); default: yield to the event loop */
  pause?: () => Promise<void>;
  debounceMs?: number;
  /** where server-side errors are reported (default console.error) */
  log?: (err: unknown) => void;
  /** the SmartMet Server for the preview (default: off); stopped when the app closes */
  smartmet?: SmartmetManager;
  /** preview proxy limits (tests) */
  preview?: PreviewOptions;
  /** run before a commit (default: the checkout's own linters, lint.ts) */
  lint?: LintHook;
  /** the gh executable for POST /api/git/pr (default "gh" on PATH) */
  gh?: string;
  /** refactoring plan store and server check timings (tests) */
  refactor?: RefactorOptions;
  /** how long after the last change a background analysis waits (default 10 s; state.ts) */
  analysisDebounceMs?: number;
  /** the published pages of press products: <dir>/<product name>/<PDFs and images> (references.ts) */
  references?: string;
  /** the GIS database of the region picker: [user@]host[:port]/database (regions.ts) */
  gis?: string;
  /** the tables areas are picked from (default: the Finnish municipalities) */
  regionSources?: RegionSource[];
}

export async function createApp(opts: AppOptions): Promise<{ app: FastifyInstance; state: CheckoutState; git: GitService }> {
  const real = fs.realpathSync.native(opts.conf);
  const co = openCheckout(confinedFs(real), real);
  const log = opts.log ?? ((err: unknown) => console.error(err));

  const app = Fastify();
  app.addHook("onRequest", securityHook({ token: opts.token, port: opts.port }));
  // Error messages can hold absolute paths (Node's fs errors do): log them, never send them.
  app.setErrorHandler((err: FastifyError, _request, reply) => {
    const status = err.statusCode !== undefined && err.statusCode >= 400 && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) {
      log(err);
      return reply.code(500).send({ error: "Internal error" });
    }
    return reply.code(status).send({ error: "Bad request" });
  });

  const state = new CheckoutState(co, {
    watch: opts.watch ?? true,
    ...(opts.analysisDebounceMs !== undefined ? { analysisDebounceMs: opts.analysisDebounceMs } : {}),
    log,
    ...(opts.pause !== undefined ? { pause: opts.pause } : {}),
    ...(opts.debounceMs !== undefined ? { debounceMs: opts.debounceMs } : {}),
  });
  const editor = new Editor(co, { written: (files) => state.noteWritten(files), log });
  const git = new GitService(co, editor, {
    written: (files: RelPath[]) => state.noteWritten(files),
    historyCleared: (reason) => state.publish({ type: "history", reason }),
    log,
    lint: opts.lint ?? ((files) => lintFiles(co, files)),
    ...(opts.gh !== undefined ? { gh: opts.gh } : {}),
  });
  // Every change of the files (own writes, the watcher) reads the git status again.
  state.subscribe((e) => {
    if (e.type === "changed") git.noteChanged();
  });
  const smartmet = opts.smartmet ?? new SmartmetManager({ mode: "off", reason: "not configured" });
  registerApi(app, co, state, editor, smartmet, git, opts.preview, opts.refactor);
  registerReferenceApi(app, opts.references);
  registerRegionApi(app, opts.gis, opts.regionSources);
  if (opts.uiDir !== undefined) await app.register(fastifyStatic, { root: path.resolve(opts.uiDir), prefix: "/" });
  app.addHook("onClose", async () => {
    state.close();
    git.close();
    await smartmet.stop();
  });
  state.start();
  return { app, state, git };
}
