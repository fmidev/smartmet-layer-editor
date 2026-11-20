// Mapping between API paths (checkout-relative POSIX, e.g. "wms/customers/fmi/products/a.json")
// and absolute paths. Absolute paths never leave the server.
import * as path from "node:path";
import { GRIDDING_DIR, type Checkout } from "@smartmet-layer-editor/core";

/**
 * The absolute path for a checkout-relative path, or undefined when the path is not acceptable:
 * empty, absolute, containing a ".", ".." or empty segment, a backslash or NUL, or not starting
 * with one of the checkout's roots (wms, dali, csection). The definition files of gridded
 * producers, gridding/<name>.json directly in the gridding directory, are accepted as well.
 */
export function toAbs(co: Checkout, rel: string): string | undefined {
  if (rel === "" || rel.includes("\\") || rel.includes("\0")) return undefined;
  const segs = rel.split("/");
  if (segs.some((s) => s === "" || s === "." || s === "..")) return undefined;
  const griddingFile = segs[0] === GRIDDING_DIR && segs.length === 2 && segs[1].endsWith(".json");
  if (!griddingFile && !(co.roots as string[]).includes(segs[0])) return undefined;
  return `${co.path}/${rel}`;
}

/**
 * The checkout-relative path of an absolute path below the checkout, normalised (".", ".." and
 * repeated or trailing slashes resolved lexically, as core builds candidate paths); throws when
 * the normalised path is not strictly below the checkout.
 */
export function toRel(co: Checkout, abs: string): string {
  const rel = path.posix.relative(co.path, path.posix.normalize(abs));
  if (rel === "" || rel === ".." || rel.startsWith("../") || path.posix.isAbsolute(rel))
    throw new Error("Path is outside the checkout");
  return rel;
}
