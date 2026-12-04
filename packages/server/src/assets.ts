// Where the editor's files are: next to the bundle when installed from the RPM
// (/usr/share/smartmet-layer-editor/{ui,smartmetd}), else in the source layout of the workspace.

import * as fs from "node:fs";
import * as path from "node:path";

/** `bundled` beside `here` when it exists, else `dev` relative to `here`. */
export function assetDir(here: string, bundled: string, dev: string): string {
  const beside = path.join(here, bundled);
  return fs.existsSync(beside) ? beside : path.resolve(here, dev);
}

/** The oldest Node.js major the editor runs on. */
export const MIN_NODE = 22;

/** Why this Node.js is too old, or undefined. */
export function checkNodeVersion(version: string): string | undefined {
  const major = Number(version.split(".")[0]);
  return major >= MIN_NODE ? undefined : `smartmet-layer-editor needs Node.js ${MIN_NODE} or newer, this is ${version} (on EL8/EL9: dnf module enable nodejs:${MIN_NODE})`;
}
