import type { Fs } from "../fs.js";
import { normPath } from "../util/path.js";

const clean = (f: string | undefined) => (f === undefined ? undefined : normPath(f));

/**
 * Port of resolve_json_include (spine/Json.cpp): the first existing candidate. Like
 * resolveFilePath, `tested` lists the server's candidate strings as it builds them (with the
 * "//" a trailing-slash layers path gives) and `file` is the hit with repeated slashes collapsed.
 */
export function resolveJsonInclude(
  fs: Fs,
  rootPath: string,
  layersPath: string,
  name: string,
): { file?: string; tested: string[] } {
  const tested: string[] = [];
  const hit = (f: string) => {
    tested.push(f);
    return fs.isFile(f);
  };
  let filename = name;
  if (filename[0] !== "/") {
    const f = layersPath + "/" + filename;
    if (hit(f)) return { file: clean(f), tested };
    filename = "/" + filename;
  }
  for (const c of [rootPath + filename, rootPath + "/resources/layers" + filename, rootPath + "/resources" + filename]) {
    if (hit(c)) return { file: clean(c), tested };
  }
  return { file: undefined, tested };
}

/** check_attack (Plugin.cpp): the server throws on "./" or ".." in a name. */
const attack = (n: string) => n.includes("./") || n.includes("..");
class AttackError extends Error {}

// The server's resolved-path cache (Plugin.cpp resolveFilePath) is deliberately not
// modelled: this follows cold-cache semantics.
function resolveInto(
  fs: Fs,
  rootPath: string,
  customer: string,
  subDir: string,
  fileName: string,
  tested: string[],
): string | undefined {
  if (customer === "" || fileName === "") return undefined;
  let filename = fileName;
  if (filename[0] !== "/") {
    if (attack(customer) || attack(filename)) throw new AttackError();
    const f = rootPath + "/customers/" + customer + subDir + filename;
    tested.push(f);
    if (fs.isFile(f)) return f;
    filename = "/" + filename;
  }
  if (attack(filename)) throw new AttackError();
  let cur = rootPath + filename;
  tested.push(cur);
  if (fs.isFile(cur)) return cur;
  if (subDir === "/filters/") {
    cur = rootPath + "/resources/filters" + filename;
    tested.push(cur);
    return fs.isFile(cur) ? cur : undefined;
  }
  // The server pushes the current candidate after each step even when it already exists,
  // so duplicates appear in the tested list; replicate that.
  cur = rootPath + "/resources/layers" + subDir + filename;
  tested.push(cur);
  if (!fs.isFile(cur)) cur = rootPath + "/resources" + subDir + filename;
  tested.push(cur);
  if (!fs.isFile(cur)) cur = rootPath + "/resources" + filename;
  tested.push(cur);
  return fs.isFile(cur) ? cur : undefined;
}

/**
 * Port of Plugin::resolveFilePath. `tested` equals the server's candidate list; `file` has
 * repeated slashes collapsed so origins compare equal to other paths.
 */
export function resolveFilePath(
  fs: Fs,
  rootPath: string,
  customer: string,
  subDir: string,
  fileName: string,
): { file?: string; tested: string[]; rejected?: true } {
  const tested: string[] = [];
  try {
    return { file: clean(resolveInto(fs, rootPath, customer, subDir, fileName, tested)), tested };
  } catch (e) {
    if (e instanceof AttackError) return { file: undefined, tested, rejected: true };
    throw e;
  }
}

/** Port of Plugin::resolveSvgPath: `name.svg` first, then `name`. */
export function resolveSvgPath(
  fs: Fs,
  rootPath: string,
  customer: string,
  subDir: string,
  name: string,
): { file?: string; tested: string[]; rejected?: true } {
  const tested: string[] = [];
  if (customer === "" || name === "") return { file: undefined, tested };
  try {
    let file = resolveInto(fs, rootPath, customer, subDir, name + ".svg", tested);
    if (file === undefined) file = resolveInto(fs, rootPath, customer, subDir, name, tested);
    return { file: clean(file), tested };
  } catch (e) {
    if (e instanceof AttackError) return { file: undefined, tested, rejected: true };
    throw e;
  }
}
