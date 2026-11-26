// Readability of a colour scale (editor suggestions, part C): neighbouring colours that look alike (CIEDE2000),
// also as people with deuteranopia or protanopia see them (Machado et al. 2009, severity 1), and the order of
// lightness (CIELAB L*). sRGB with the D65 white.

export interface Lab { L: number; a: number; b: number }

const HEX6 = /^#([0-9a-f]{6})$/i;
const channel = (hex: string, i: number) => parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255;
const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

function linearOf(hex: string): [number, number, number] {
  return [toLinear(channel(hex, 0)), toLinear(channel(hex, 1)), toLinear(channel(hex, 2))];
}

function labOfLinear([r, g, b]: [number, number, number]): Lab {
  const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
  const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
  const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  const fx = f(x), fy = f(y), fz = f(z);
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) };
}

/** CIELAB of a #rrggbb colour; undefined for anything else. */
export function labOf(hex: string): Lab | undefined {
  return HEX6.test(hex) ? labOfLinear(linearOf(hex)) : undefined;
}

/** The CIEDE2000 colour difference of two CIELAB colours. */
export function ciede2000(p: Lab, q: Lab): number {
  const rad = Math.PI / 180;
  const C1 = Math.hypot(p.a, p.b), C2 = Math.hypot(q.a, q.b);
  const Cm = (C1 + C2) / 2;
  const G = 0.5 * (1 - Math.sqrt(Cm ** 7 / (Cm ** 7 + 25 ** 7)));
  const a1 = (1 + G) * p.a, a2 = (1 + G) * q.a;
  const c1 = Math.hypot(a1, p.b), c2 = Math.hypot(a2, q.b);
  const h = (b: number, a: number) => { if (a === 0 && b === 0) return 0; const d = Math.atan2(b, a) / rad; return d < 0 ? d + 360 : d; };
  const h1 = h(p.b, a1), h2 = h(q.b, a2);
  const dL = q.L - p.L, dC = c2 - c1;
  let dh = 0;
  if (c1 * c2 !== 0) { dh = h2 - h1; if (dh > 180) dh -= 360; else if (dh < -180) dh += 360; }
  const dH = 2 * Math.sqrt(c1 * c2) * Math.sin((dh / 2) * rad);
  const Lm = (p.L + q.L) / 2, cm = (c1 + c2) / 2;
  let hm = h1 + h2;
  if (c1 * c2 !== 0) { if (Math.abs(h1 - h2) > 180) hm += h1 + h2 < 360 ? 360 : -360; hm /= 2; }
  const T = 1 - 0.17 * Math.cos((hm - 30) * rad) + 0.24 * Math.cos(2 * hm * rad) + 0.32 * Math.cos((3 * hm + 6) * rad) - 0.2 * Math.cos((4 * hm - 63) * rad);
  const dTheta = 30 * Math.exp(-(((hm - 275) / 25) ** 2));
  const Rc = 2 * Math.sqrt(cm ** 7 / (cm ** 7 + 25 ** 7));
  const Sl = 1 + (0.015 * (Lm - 50) ** 2) / Math.sqrt(20 + (Lm - 50) ** 2);
  const Sc = 1 + 0.045 * cm, Sh = 1 + 0.015 * cm * T;
  const Rt = -Math.sin(2 * dTheta * rad) * Rc;
  return Math.sqrt((dL / Sl) ** 2 + (dC / Sc) ** 2 + (dH / Sh) ** 2 + Rt * (dC / Sc) * (dH / Sh));
}

export type Deficiency = "deuteranopia" | "protanopia";
const MACHADO: Record<Deficiency, number[][]> = {
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
};

/** The colour as seen with the deficiency (#rrggbb); the input when it is not #rrggbb. */
export function simulateDeficiency(hex: string, d: Deficiency): string {
  if (!HEX6.test(hex)) return hex;
  const lin = linearOf(hex);
  const m = MACHADO[d];
  return "#" + m.map((row) => Math.round(clamp01(toGamma(clamp01(row[0]! * lin[0] + row[1]! * lin[1] + row[2]! * lin[2]))) * 255).toString(16).padStart(2, "0")).join("");
}

export interface ReadabilityFinding {
  kind: "alike" | "alike-cvd" | "lightness";
  /** band indices (in the given order) the finding is about */
  bands: number[];
  text: string;
  /** the colour difference of the pair, as seen */
  difference?: number;
  deficiency?: Deficiency;
}

/**
 * Findings of a scale's colours in band order (undefined: a band without a #rrggbb colour, skipped): pairs
 * of neighbours closer than `minDifference` (CIEDE2000), pairs that are distinct with normal vision but not
 * with deuteranopia or protanopia, and a lightness that changes direction more than once (not sequential,
 * and not one diverging turn).
 */
export function scaleReadability(colours: (string | undefined)[], minDifference = 5): ReadabilityFinding[] {
  const out: ReadabilityFinding[] = [];
  const labs = colours.map((c) => (c ? labOf(c) : undefined));
  for (let i = 0; i + 1 < colours.length; i++) {
    const a = labs[i], b = labs[i + 1];
    if (!a || !b) continue;
    const d = ciede2000(a, b);
    if (d < minDifference) {
      out.push({ kind: "alike", bands: [i, i + 1], difference: d, text: `Bands ${i + 1} and ${i + 2} look alike (ΔE00 ${d.toFixed(1)} < ${minDifference})` });
      continue;
    }
    for (const def of ["deuteranopia", "protanopia"] as const) {
      const sa = labOf(simulateDeficiency(colours[i]!, def))!, sb = labOf(simulateDeficiency(colours[i + 1]!, def))!;
      const ds = ciede2000(sa, sb);
      if (ds < minDifference) {
        out.push({ kind: "alike-cvd", bands: [i, i + 1], difference: ds, deficiency: def, text: `Bands ${i + 1} and ${i + 2} look alike with ${def} (ΔE00 ${ds.toFixed(1)})` });
        break;
      }
    }
  }
  // lightness direction changes, ignoring steps below 2 L*
  const L = labs.filter((x): x is Lab => x !== undefined).map((x) => x.L);
  let dir = 0, turns = 0;
  for (let i = 1; i < L.length; i++) {
    const d = L[i]! - L[i - 1]!;
    if (Math.abs(d) < 2) continue;
    const s = Math.sign(d);
    if (dir !== 0 && s !== dir) turns++;
    dir = s;
  }
  if (turns > 1) out.push({ kind: "lightness", bands: [], text: `The lightness changes direction ${turns} times: the order of the values is hard to read without the legend (a sequential scale goes one way, a diverging one turns once)` });
  return out;
}
