// @wms-editor/core/node: the Node.js-only part of core (it imports node:fs). The main entry
// (src/index.ts) is browser-safe and never imports this file. Consumed as TypeScript source for
// now; a build step (emitting JS and .d.ts) is a phase-2 concern.
import * as nodeFsApi from "node:fs";
import { byName, decodeUtf8, type Fs } from "./fs.js";

/** Fs over the real file system (synchronous node:fs). readText is strict UTF-8 (see Fs). */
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

