import type { Fs } from "../fs.js";
import { compareBytes } from "../util/compare.js";
import { normPath } from "../util/path.js";

export type RootKind = "wms" | "dali" | "csection";
export interface Checkout {
  fs: Fs;
  path: string;
  roots: RootKind[];
}
export interface ProductRef {
  root: RootKind;
  customer: string;
  file: string;
  /** path under products/ without ".json" */
  name: string;
  /** only for wms */
  layerName?: string;
}

const ROOT_KINDS: RootKind[] = ["wms", "dali", "csection"];

/** The path is normalised once (repeated and trailing slashes removed) so derived paths compare equal. */
export function openCheckout(fs: Fs, path: string): Checkout {
  if (!path.startsWith("/")) throw new Error(`Checkout path must be absolute: ${path}`);
  const p = normPath(path).replace(/\/$/, "");
  return { fs, path: p, roots: ROOT_KINDS.filter((r) => fs.isDir(`${p}/${r}`)) };
}

export function rootDir(co: Checkout, root: RootKind): string {
  return `${co.path}/${root}`;
}

export function layersDir(co: Checkout, root: RootKind, customer: string): string {
  return `${rootDir(co, root)}/customers/${customer}/layers`;
}

export function listCustomers(co: Checkout, root: RootKind): string[] {
  return co.fs
    .list(`${rootDir(co, root)}/customers`)
    .filter((e) => e.isDir)
    .map((e) => e.name);
}

/** Port of looks_valid_filename (wms/Config.cpp). */
export function looksValidFilename(name: string): boolean {
  return name !== "" && !name.startsWith(".") && !name.endsWith("~") && name.endsWith(".json");
}

/**
 * The temporary product the editor writes to check that an external SmartMet Server reads this checkout
 * (server/src/rootcheck.ts). The server must see it; the editor's own views, index and git status never do.
 */
export const isProbeFilename = (name: string): boolean => /^slayer-probe-[0-9a-f]{16}\.json$/.test(name);

/** customer + ":" + each directory below products/ + ":" + file stem */
export function wmsLayerName(customer: string, name: string): string {
  return [customer, ...name.split("/")].join(":");
}

export function listProducts(co: Checkout, root: RootKind, customer?: string): ProductRef[] {
  const out: ProductRef[] = [];
  const customers = customer !== undefined ? [customer] : listCustomers(co, root);
  for (const c of customers) {
    const base = `${rootDir(co, root)}/customers/${c}/products`;
    const mine: ProductRef[] = [];
    // The server's recursive_directory_iterator does not follow directory symlinks.
    const walk = (dir: string, rel: string) => {
      for (const e of co.fs.list(dir)) {
        const p = `${dir}/${e.name}`;
        if (e.isDir) {
          if (!e.isSymlink) walk(p, `${rel}${e.name}/`);
        } else if (looksValidFilename(e.name) && !isProbeFilename(e.name) && co.fs.isFile(p)) {
          const name = rel + e.name.slice(0, -".json".length);
          const ref: ProductRef = { root, customer: c, file: p, name };
          if (root === "wms") ref.layerName = wmsLayerName(c, name);
          mine.push(ref);
        }
      }
    };
    walk(base, "");
    mine.sort((a, b) => compareBytes(a.name, b.name));
    out.push(...mine);
  }
  return out;
}

/** Every regular file below `dir`, recursive, byte order; directory symlinks are not followed. */
function listFilesUnder(co: Checkout, dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of co.fs.list(d)) {
      const p = `${d}/${e.name}`;
      if (e.isDir) {
        if (!e.isSymlink) walk(p);
      } else if (co.fs.isFile(p)) out.push(p);
    }
  };
  walk(dir);
  return out.sort(compareBytes);
}

/** Absolute paths of every file under customers/<customer>/layers/. */
export function listLayerFiles(co: Checkout, root: RootKind, customer: string): string[] {
  return listFilesUnder(co, layersDir(co, root, customer));
}

/** Absolute paths of every file under <root>/resources/. */
export function listResourceFiles(co: Checkout, root: RootKind): string[] {
  return listFilesUnder(co, `${rootDir(co, root)}/resources`);
}

/**
 * Every symbolic link (to a file or a directory, dangling too) below the checkout's roots, absolute,
 * in byte order. Directory symlinks are reported, not followed. Awaits `pause` every 50 directories.
 */
export async function symlinksUnder(co: Checkout, pause?: () => Promise<void>): Promise<string[]> {
  const out: string[] = [];
  let n = 0;
  const walk = async (dir: string) => {
    if (++n % 50 === 0) await pause?.();
    for (const e of co.fs.list(dir)) {
      const p = `${dir}/${e.name}`;
      if (e.isSymlink === true) out.push(p);
      else if (e.isDir) await walk(p);
    }
  };
  for (const root of co.roots) await walk(rootDir(co, root));
  return out.sort(compareBytes);
}
