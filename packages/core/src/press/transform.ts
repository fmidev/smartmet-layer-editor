// The translate part of an SVG transform attribute, as press layers use it to place groups (press-layers.md §8.2).

const NUM = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?`;
const TRANSLATE = new RegExp(String.raw`translate\(\s*(${NUM})(?:\s*,?\s*(${NUM}))?\s*\)`);

/** The translate of a transform, [0, 0] when it has none. */
export function parseTranslate(transform: string | undefined): [number, number] {
  const m = transform === undefined ? null : TRANSLATE.exec(transform);
  if (!m) return [0, 0];
  return [Number(m[1]), m[2] === undefined ? 0 : Number(m[2])];
}

/** True when the transform is nothing but a translate (or empty). */
export function isPureTranslate(transform: string | undefined): boolean {
  return transform === undefined || transform.replace(TRANSLATE, "").trim() === "";
}

/** A number rounded to 1e-4 without trailing zeros or negative zero. */
export function fmtNum(n: number): string {
  const r = Math.round(n * 1e4) / 1e4;
  return String(Object.is(r, -0) ? 0 : r);
}

export const formatTransform = (x: number, y: number): string => `translate(${fmtNum(x)},${fmtNum(y)})`;

/** The transform with its translate replaced by (x, y), or prefixed when it has none. */
export function withTranslate(transform: string | undefined, x: number, y: number): string {
  const t = formatTransform(x, y);
  if (transform === undefined || transform.trim() === "") return t;
  return TRANSLATE.test(transform) ? transform.replace(TRANSLATE, t) : `${t} ${transform.trim()}`;
}
