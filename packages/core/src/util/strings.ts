import type { RNode } from "../resolve/rnode.js";

/**
 * Json::Value::asString(): null or absent → "", strings as is, booleans "true"/"false", numbers
 * formatted; undefined where jsoncpp throws (array, object). jsoncpp keeps integers and reals
 * apart, JSON.parse does not: an integral number is printed as an integer ("3", where a real
 * 3.0 would give "3.0"), other numbers with 17 significant digits and trailing zeros removed
 * ("%.17g" as jsoncpp's valueToString: 0.1 → "0.10000000000000001", 1e-7 →
 * "9.9999999999999995e-08"). The server uses it wherever a setting is read as a string: variant names,
 * qids, layer_type, autoqid / autoclass (JsonTools::remove_string), style keys.
 */
export function asString(n: RNode | undefined): string | undefined {
  if (n === undefined) return "";
  if (n.kind !== "scalar") return undefined;
  const v = n.value;
  if (v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "boolean") return v ? "true" : "false";
  if (Number.isInteger(v)) return String(v);
  return printfG(v, 17);
}

/**
 * Fmi::to_string(double) (macgyver StringConversion.cpp): `printf("%g")`, 6 significant digits,
 * trailing zeros removed, exponent form when the decimal exponent is < -4 or >= 6. Used by
 * Attributes::init for real-valued attributes.
 *
 * Both formatters round ties away from zero (JavaScript's toExponential / toFixed) where glibc
 * rounds them to even; only exactly representable midpoints can differ.
 */
export function fmiToString(x: number): string {
  return printfG(x, 6);
}

/** C `printf("%.<precision>g", x)` for a finite or special double (glibc spelling of inf / nan). */
function printfG(x: number, precision: number): string {
  if (Number.isNaN(x)) return "nan";
  if (x === Infinity) return "inf";
  if (x === -Infinity) return "-inf";
  if (x === 0) return Object.is(x, -0) ? "-0" : "0";
  const [mant, expStr] = x.toExponential(precision - 1).split("e");
  const e = Number(expStr);
  const strip = (s: string) => (s.includes(".") ? s.replace(/\.?0+$/, "") : s);
  if (e < -4 || e >= precision) return `${strip(mant)}e${e < 0 ? "-" : "+"}${String(Math.abs(e)).padStart(2, "0")}`;
  return strip(x.toFixed(precision - 1 - e));
}
