import type { Fs } from "../fs.js";

/** Port of resolve_json_include (spine/Json.cpp). Returns the first existing candidate. */
export function resolveJsonInclude(
  fs: Fs,
  rootPath: string,
  layersPath: string,
  name: string,
): string | undefined {
  let filename = name;
  if (filename[0] !== "/") {
    const f = layersPath + "/" + filename;
    if (fs.isFile(f)) return f;
    filename = "/" + filename;
  }
  for (const c of [
    rootPath + filename,
    rootPath + "/resources/layers" + filename,
    rootPath + "/resources" + filename,
  ]) {
    if (fs.isFile(c)) return c;
  }
  return undefined;
}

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
    const f = rootPath + "/customers/" + customer + subDir + filename;
    tested.push(f);
    if (fs.isFile(f)) return f;
    filename = "/" + filename;
  }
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

/** Port of Plugin::resolveFilePath. `tested` equals the server's candidate list. */
export function resolveFilePath(
  fs: Fs,
  rootPath: string,
  customer: string,
  subDir: string,
  fileName: string,
): { file?: string; tested: string[] } {
  const tested: string[] = [];
  const file = resolveInto(fs, rootPath, customer, subDir, fileName, tested);
  return { file, tested };
}

/** Port of Plugin::resolveSvgPath: `name.svg` first, then `name`. */
export function resolveSvgPath(
  fs: Fs,
  rootPath: string,
  customer: string,
  subDir: string,
  name: string,
): { file?: string; tested: string[] } {
  const tested: string[] = [];
  let file = resolveInto(fs, rootPath, customer, subDir, name + ".svg", tested);
  if (file === undefined) file = resolveInto(fs, rootPath, customer, subDir, name, tested);
  return { file, tested };
}
