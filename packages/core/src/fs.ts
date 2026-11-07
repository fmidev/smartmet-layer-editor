import * as nodeFsApi from "node:fs";
import type { Issue } from "./types.js";
import { normPath } from "./util/path.js";

export interface Fs {
  /**
   * The file's text; undefined if it is missing, not a file or unreadable. Text that does not
   * round-trip to the file's bytes is reported as unreadable too: a file that is not valid UTF-8
   * gives undefined (never replacement characters), so an edit cannot write U+FFFD over bytes it
   * did not touch. A UTF-8 byte order mark is kept as U+FEFF.
   */
  readText(abs: string): string | undefined;
  /**
   * The file's raw bytes; undefined if missing, not a file or unreadable. Optional: with it,
   * readTextFile tells a file that is not UTF-8 (`file-not-utf8`) from a missing one
   * (`file-missing`), and the usage index hashes the exact bytes.
   */
  readBytes?(abs: string): Uint8Array | undefined;
  isFile(abs: string): boolean;
  isDir(abs: string): boolean;
  /** sorted by name, [] if missing */
  list(absDir: string): { name: string; isDir: boolean; isSymlink?: boolean }[];
}

/** Strict UTF-8 decoding: undefined for invalid bytes; a byte order mark is kept. */
export function decodeUtf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/**
 * Read a file's text for parsing, reporting why it is unusable: `file-not-utf8` when the bytes
 * can be read (Fs.readBytes) but are not valid UTF-8, `file-missing` otherwise.
 */
export function readTextFile(fs: Fs, file: string, issues: Issue[]): string | undefined {
  const text = fs.readText(file);
  if (text !== undefined) return text;
  if (fs.readBytes?.(file) !== undefined) {
    issues.push({
      severity: "error",
      code: "file-not-utf8",
      message: `File '${file}' is not valid UTF-8 text; it cannot be edited safely`,
      file,
    });
  } else {
    issues.push({ severity: "error", code: "file-missing", message: `File '${file}' is missing or unreadable`, file });
  }
  return undefined;
}

const byName = (a: { name: string }, b: { name: string }) =>
  a.name < b.name ? -1 : a.name > b.name ? 1 : 0;

export const nodeFs: Fs = {
  readText(abs) {
    const bytes = nodeFs.readBytes!(abs);
    return bytes === undefined ? undefined : decodeUtf8(bytes);
  },
  readBytes(abs) {
    try {
      if (!nodeFsApi.statSync(abs).isFile()) return undefined;
      const b = nodeFsApi.readFileSync(abs);
      return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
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

/**
 * In-memory Fs. Keys are absolute posix paths; directories are implied. A value given as bytes
 * is decoded like nodeFs (readText undefined when it is not valid UTF-8).
 */
export function memFs(input: Record<string, string | Uint8Array>): Fs {
  // Repeated slashes are one separator, as in a POSIX path lookup ("layers//a.json").
  const norm = (p: string) => {
    const c = normPath(p);
    return c.length > 1 ? c.replace(/\/+$/, "") : c;
  };
  const files: Record<string, string | Uint8Array> = Object.create(null);
  for (const [k, v] of Object.entries(input)) files[norm(k)] = v;
  return {
    readText: (abs) => {
      const k = norm(abs);
      if (!Object.hasOwn(files, k)) return undefined;
      const v = files[k];
      return typeof v === "string" ? v : decodeUtf8(v);
    },
    readBytes: (abs) => {
      const k = norm(abs);
      if (!Object.hasOwn(files, k)) return undefined;
      const v = files[k];
      return typeof v === "string" ? new TextEncoder().encode(v) : v;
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
