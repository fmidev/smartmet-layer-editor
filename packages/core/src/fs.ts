import * as nodeFsApi from "node:fs";
import { normPath } from "./util/path.js";

export interface Fs {
  /** undefined if missing or not a file */
  readText(abs: string): string | undefined;
  isFile(abs: string): boolean;
  isDir(abs: string): boolean;
  /** sorted by name, [] if missing */
  list(absDir: string): { name: string; isDir: boolean; isSymlink?: boolean }[];
}

const byName = (a: { name: string }, b: { name: string }) =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

export const nodeFs: Fs = {
  readText(abs) {
    try {
      if (!nodeFsApi.statSync(abs).isFile()) return undefined;
      return nodeFsApi.readFileSync(abs, "utf8");
    } catch {
      return undefined;
    }
  },
  isFile(abs) {
    try {
      return nodeFsApi.statSync(abs).isFile();
    } catch {
      return false;
    }
  },
  isDir(abs) {
    try {
      return nodeFsApi.statSync(abs).isDirectory();
    } catch {
      return false;
    }
  },
  list(absDir) {
    try {
      return nodeFsApi
        .readdirSync(absDir, { withFileTypes: true })
        .map((e) => ({
          name: e.name,
          isDir: e.isDirectory() || (e.isSymbolicLink() && nodeFs.isDir(`${absDir}/${e.name}`)),
          ...(e.isSymbolicLink() ? { isSymlink: true } : {}),
        }))
        .sort(byName);
    } catch {
      return [];
    }
  },
};

/** In-memory Fs. Keys are absolute posix paths; directories are implied. */
export function memFs(input: Record<string, string>): Fs {
  // Repeated slashes are one separator, as in a POSIX path lookup ("layers//a.json").
  const norm = (p: string) => {
    const c = normPath(p);
    return c.length > 1 ? c.replace(/\/+$/, "") : c;
  };
  const files: Record<string, string> = Object.create(null);
  for (const [k, v] of Object.entries(input)) files[norm(k)] = v;
  return {
    readText: (abs) => {
      const k = norm(abs);
      return Object.hasOwn(files, k) ? files[k] : undefined;
    },
    isFile: (abs) => Object.hasOwn(files, norm(abs)),
    isDir(abs) {
      const prefix = norm(abs) === "/" ? "/" : norm(abs) + "/";
      return Object.keys(files).some((k) => k.startsWith(prefix));
    },
    list(absDir) {
      const prefix = norm(absDir) === "/" ? "/" : norm(absDir) + "/";
      const seen = new Map<string, boolean>();
      for (const k of Object.keys(files)) {
        if (!k.startsWith(prefix)) continue;
        const rest = k.slice(prefix.length);
        const i = rest.indexOf("/");
        if (i < 0) seen.set(rest, seen.get(rest) ?? false);
        else seen.set(rest.slice(0, i), true);
      }
      return [...seen].map(([name, isDir]) => ({ name, isDir })).sort(byName);
    },
  };
}
