// Does an external SmartMet Server read this checkout? The editor writes a hidden product that needs no
// data (a graticule, a map layer without a database shape) as
// wms/customers/<customer>/products/slayer-probe-<random>.json and asks the server's GetCapabilities with
// show_hidden=1 until the layer appears or the time runs out, then removes the file. Seen: the server's WMS
// root is this checkout. Not seen: it reads other files, so the preview would not show the edits.
//
// The probe is never shown by the editor (isProbeFilename: tree, index, watcher, git status). A probe left
// behind by a killed editor is removed at the next check.
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { isProbeFilename, wmsLayerName } from "@smartmet-layer-editor/core";

export type RootCheckResult =
  | { result: "verified" }
  /** the probe was not published in time */
  | { result: "mismatch"; reason: string }
  /** the check could not be made (no WMS customer, cannot write, stopped) */
  | { result: "unknown"; reason: string };

export interface RootCheckOptions {
  /** GetCapabilities poll interval and limit (default 5 s, 120 s) */
  pollMs?: number;
  timeoutMs?: number;
}

export const ROOT_CHECK_TIMEOUT_MS = 120_000;

/** Probes written and not yet removed, for the exit handler. */
const pending = new Set<string>();

/** Removes the probes of this process synchronously (process exit). */
export function removeProbesSync(): void {
  for (const f of pending) {
    try {
      fs.rmSync(f, { force: true });
    } catch {
      // nothing more to do on exit
    }
  }
  pending.clear();
}

/** The legend templates the WMS plugin requires of every layer's customer (Layer::setCustomer). */
const REQUIRED_TEMPLATES = ["symbol", "isoband", "isoline"];

/** The lower-case template names (without .json) in a legends/templates directory. */
function templates(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -".json".length).toLowerCase());
  } catch {
    return [];
  }
}

/**
 * The products directory the probe goes to: the first customer (sorted) of the WMS root that has one and
 * whose layers the server accepts at all (the legend templates, common or the customer's own).
 */
export function probeDir(conf: string): { dir: string; customer: string } | undefined {
  const customers = path.join(conf, "wms", "customers");
  let names: string[];
  try {
    names = fs.readdirSync(customers).sort();
  } catch {
    return undefined;
  }
  const common = templates(path.join(conf, "wms", "legends", "templates"));
  for (const customer of names) {
    if (customer.startsWith(".")) continue;
    const dir = path.join(customers, customer, "products");
    const have = new Set([...common, ...templates(path.join(customers, customer, "legends", "templates"))]);
    if (!REQUIRED_TEMPLATES.every((t) => have.has(t))) continue;
    try {
      if (fs.statSync(dir).isDirectory() && !fs.lstatSync(dir).isSymbolicLink()) return { dir, customer };
    } catch {
      // not there
    }
  }
  return undefined;
}

/** Removes probes left in the products directories by an editor that was killed. */
export function removeStaleProbes(conf: string): void {
  const customers = path.join(conf, "wms", "customers");
  let names: string[];
  try {
    names = fs.readdirSync(customers);
  } catch {
    return;
  }
  for (const c of names) {
    const dir = path.join(customers, c, "products");
    let files: string[];
    try {
      files = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const f of files) {
      const abs = path.join(dir, f);
      if (isProbeFilename(f) && !pending.has(abs)) fs.rmSync(abs, { force: true });
    }
  }
}

const PROBE_JSON = (id: string) =>
  `${JSON.stringify(
    {
      hidden: true,
      title: "smartmet-layer-editor probe",
      abstract: `Temporary file ${id} written by smartmet-layer-editor to check that this server reads its checkout. It is removed automatically.`,
      views: [{ qid: "v1", layers: [{ qid: "l1", layer_type: "graticule" }] }],
    },
    null,
    2,
  )}\n`;

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

/** Whether the server's GetCapabilities (hidden layers included) names `layer`; undefined when it did not answer. */
async function published(url: string, layer: string, signal: AbortSignal): Promise<boolean | undefined> {
  const q = new URLSearchParams({ service: "WMS", request: "GetCapabilities", version: "1.3.0", show_hidden: "1" });
  try {
    const r = await fetch(`${url}/wms?${q}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
    if (r.status !== 200) {
      await r.body?.cancel();
      return undefined;
    }
    const text = await r.text();
    const escaped = layer.replace(/&/g, "&amp;").replace(/</g, "&lt;");
    return text.includes(`<Name>${escaped}</Name>`);
  } catch {
    return undefined;
  }
}

/** Runs the check once (see the file comment). Never rejects. */
export async function checkRoots(url: string, conf: string, signal: AbortSignal, opts: RootCheckOptions = {}): Promise<RootCheckResult> {
  const target = probeDir(conf);
  if (target === undefined)
    return {
      result: "unknown",
      reason:
        "cannot check which files the server reads: no WMS customer has a products directory and the legend templates " +
        "symbol, isoband and isoline (wms/legends/templates), which the server needs for any layer",
    };
  try {
    removeStaleProbes(conf);
  } catch {
    // a leftover that cannot be removed does not stop the check
  }
  const id = crypto.randomBytes(8).toString("hex");
  const name = `slayer-probe-${id}.json`;
  const file = path.join(target.dir, name);
  const layer = wmsLayerName(target.customer, name.slice(0, -".json".length));
  try {
    fs.writeFileSync(file, PROBE_JSON(id), { flag: "wx", mode: 0o644 });
  } catch (err) {
    return { result: "unknown", reason: `cannot check which files the server reads: cannot write a probe (${(err as NodeJS.ErrnoException).code ?? "error"})` };
  }
  pending.add(file);
  try {
    const timeout = opts.timeoutMs ?? ROOT_CHECK_TIMEOUT_MS;
    const deadline = Date.now() + timeout;
    let answered = false;
    while (!signal.aborted) {
      const seen = await published(url, layer, signal);
      if (seen === true) return { result: "verified" };
      if (seen === false) answered = true;
      if (Date.now() >= deadline) break;
      await sleep(Math.min(opts.pollMs ?? 5000, Math.max(0, deadline - Date.now())), signal);
    }
    if (signal.aborted) return { result: "unknown", reason: "the check was stopped" };
    const seconds = Math.round(timeout / 1000);
    if (!answered) return { result: "unknown", reason: `cannot check which files the server reads: its WMS GetCapabilities did not answer within ${seconds} s` };
    return {
      result: "mismatch",
      reason:
        `The server did not publish a test layer written to this checkout within ${seconds} s: it probably reads ` +
        "another directory, and the preview does not show your edits. Check the WMS and Dali roots in its configuration.",
    };
  } finally {
    fs.rmSync(file, { force: true });
    pending.delete(file);
  }
}
