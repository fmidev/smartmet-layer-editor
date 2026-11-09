// Every file access of the server goes through confinedFs: a path whose real location (after
// following symlinks) is not the checkout root or inside it reads as missing.
import * as fs from "node:fs";
import * as path from "node:path";
import type { Fs } from "@smartmet-layer-editor/core";
import { nodeFs } from "@smartmet-layer-editor/core/node";

/**
 * Fs over `base` confined to `rootReal` (an already resolved real path). Each operation resolves
 * its path with realpath first; when that fails or lands outside the root, the file behaves as
 * missing (readText/readBytes undefined, isFile/isDir false, list []). `list` drops entries whose
 * real path is outside. The base is called with the resolved path.
 */
export function confinedFs(rootReal: string, base: Fs = nodeFs): Fs {
  const real = (abs: string): string | undefined => {
    let r: string;
    try {
      r = fs.realpathSync.native(abs);
    } catch {
      return undefined;
    }
    const rel = path.relative(rootReal, r);
    const outside = rel === ".." || rel.startsWith("../") || path.isAbsolute(rel);
    return outside ? undefined : r;
  };
  const readBytes = base.readBytes;
  return {
    readText(abs) {
      const r = real(abs);
      return r === undefined ? undefined : base.readText(r);
    },
    ...(readBytes
      ? {
          readBytes(abs: string) {
            const r = real(abs);
            return r === undefined ? undefined : readBytes.call(base, r);
          },
        }
      : {}),
    isFile(abs) {
      const r = real(abs);
      return r !== undefined && base.isFile(r);
    },
    isDir(abs) {
      const r = real(abs);
      return r !== undefined && base.isDir(r);
    },
    list(absDir) {
      const r = real(absDir);
      if (r === undefined) return [];
      return base.list(r).filter((e) => real(`${r}/${e.name}`) !== undefined);
    },
  };
}
