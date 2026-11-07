// Mapping between API paths (checkout-relative POSIX, e.g. "wms/customers/fmi/products/a.json")
// and absolute paths. Absolute paths never leave the server.
import type { Checkout } from "@tessera/core";

/**
 * The absolute path for a checkout-relative path, or undefined when the path is not acceptable:
 * empty, absolute, containing a ".", ".." or empty segment, a backslash or NUL, or not starting
 * with one of the checkout's roots (wms, dali, csection).
 */
export function toAbs(co: Checkout, rel: string): string | undefined {
  if (rel === "" || rel.includes("\\") || rel.includes("\0")) return undefined;
  const segs = rel.split("/");
  if (segs.some((s) => s === "" || s === "." || s === "..")) return undefined;
  if (!(co.roots as string[]).includes(segs[0])) return undefined;
  return `${co.path}/${rel}`;
}

/** The checkout-relative path of an absolute path below the checkout; throws otherwise. */
export function toRel(co: Checkout, abs: string): string {
  const prefix = `${co.path}/`;
  if (!abs.startsWith(prefix) || abs.length === prefix.length) throw new Error("Path is outside the checkout");
  return abs.slice(prefix.length);
}
