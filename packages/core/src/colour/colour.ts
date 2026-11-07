import { converter, interpolate, modeHsl, modeLrgb, modeOklab, modeOklch, modeRgb, parse, samples, useMode } from "culori/fn";

useMode(modeRgb);
useMode(modeHsl);
useMode(modeLrgb);
useMode(modeOklab);
useMode(modeOklch);
const toRgb = converter("rgb");

export type Colour =
  | { kind: "rgba"; r: number; g: number; b: number; a: number; source: string }
  | { kind: "none" | "transparent" | "currentColor"; source: string }
  | { kind: "opaque"; source: string };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function parseColour(css: string): Colour {
  const t = css.trim();
  const lower = t.toLowerCase();
  if (lower === "none") return { kind: "none", source: css };
  if (lower === "transparent") return { kind: "transparent", source: css };
  if (lower === "currentcolor") return { kind: "currentColor", source: css };
  if (t === "") return { kind: "opaque", source: css };
  const p = parse(t);
  if (!p) return { kind: "opaque", source: css };
  const c = toRgb(p);
  if (!c) return { kind: "opaque", source: css };
  return {
    kind: "rgba",
    r: Math.round(clamp(c.r * 255, 0, 255)),
    g: Math.round(clamp(c.g * 255, 0, 255)),
    b: Math.round(clamp(c.b * 255, 0, 255)),
    a: c.alpha === undefined ? 1 : clamp(c.alpha, 0, 1),
    source: css,
  };
}

function hex2(n: number): string {
  return Math.round(clamp(n, 0, 255)).toString(16).padStart(2, "0");
}

function hexOf(c: { r: number; g: number; b: number; a: number }): string {
  const base = `#${hex2(c.r)}${hex2(c.g)}${hex2(c.b)}`;
  return c.a >= 1 ? base : base + hex2(c.a * 255);
}

function trimmed(a: number): string {
  return String(Number(a.toFixed(3)));
}

function rgbOf(c: { r: number; g: number; b: number; a: number }, opts: { sep?: string; fn?: string; alphaDecimals?: number } = {}): string {
  const sep = opts.sep ?? ",";
  const vals = [Math.round(c.r), Math.round(c.g), Math.round(c.b)].join(sep);
  if (c.a >= 1 && opts.fn !== "rgba") return `rgb(${vals})`;
  const needed = (trimmed(c.a).split(".")[1] ?? "").length;
  const alpha = c.a.toFixed(Math.max(opts.alphaDecimals ?? 0, needed));
  return `rgba(${vals}${sep}${alpha})`;
}

export function formatColour(c: Colour, style: "hex" | "rgb" | "keep"): string {
  if (c.kind !== "rgba") return c.source;
  if (style === "hex") return hexOf(c);
  if (style === "rgb") return rgbOf(c);
  const orig = parseColour(c.source);
  if (orig.kind === "rgba" && orig.r === c.r && orig.g === c.g && orig.b === c.b && orig.a === c.a) return c.source;
  const src = c.source.trim();
  if (src.startsWith("#")) return hexOf(c);
  const m = /^(rgba?)\(([^)]*)\)$/i.exec(src);
  if (m) {
    const sep = /,\s+/.test(m[2]!) ? ", " : ",";
    const alphaMatch = /,\s*([0-9.]+)\s*$/.exec(m[2]!);
    const alphaDecimals = alphaMatch && m[2]!.split(",").length === 4
      ? (alphaMatch[1]!.split(".")[1]?.length ?? 0)
      : undefined;
    return rgbOf(c, {
      sep,
      fn: m[1]!.toLowerCase(),
      alphaDecimals,
    });
  }
  return hexOf(c);
}

export function interpolatePalette(stops: Colour[], n: number): Colour[] {
  if (stops.length < 2) throw new Error("interpolatePalette needs at least 2 stops");
  if (!Number.isInteger(n) || n < 2) throw new Error("interpolatePalette needs n >= 2");
  stops = stops.map((s) => (s.kind === "transparent" ? { kind: "rgba", r: 0, g: 0, b: 0, a: 0, source: s.source } : s));
  const cols = stops.map((s) => (s.kind === "rgba" ? { mode: "rgb" as const, r: s.r / 255, g: s.g / 255, b: s.b / 255, alpha: s.a } : undefined));
  if (cols.some((x) => !x)) throw new Error("interpolatePalette needs rgba stops");
  const f = interpolate(cols as NonNullable<(typeof cols)[number]>[], "oklch");
  return samples(n).map((t, i) => {
    const end = i === 0 ? stops[0] : i === n - 1 ? stops[stops.length - 1] : undefined;
    if (end && end.kind === "rgba") return { ...end };
    const c = toRgb(f(t));
    const r = Math.round(clamp(c.r * 255, 0, 255));
    const g = Math.round(clamp(c.g * 255, 0, 255));
    const b = Math.round(clamp(c.b * 255, 0, 255));
    const a = c.alpha === undefined ? 1 : Math.round(clamp(c.alpha, 0, 1) * 1000) / 1000;
    const out: Colour = { kind: "rgba", r, g, b, a, source: "" };
    out.source = hexOf(out);
    return out;
  });
}
