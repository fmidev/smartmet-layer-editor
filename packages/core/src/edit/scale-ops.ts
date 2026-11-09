// Colour scale operations (spec §4.5): pure functions of a Scale (readScale) that return the
// JsonEdit / CssEdit lists to apply, per file. Paths in FileEdits are the absolute paths of the
// Scale's origins; the server maps them to checkout-relative ones and applies them as one batch.
//
// Refusals throw ScaleOpError (message = the reason to show).
//
// Naming rules shared by the operations:
// - A band's qid / class written literally is edited in the band. Bands named by the layer's
//   autoqid / autoclass have no literal name; they follow their limits by themselves, and
//   regenerateNames changes the layer's pattern when every band of the scale is auto-named
//   (otherwise it writes literal names into the bands).
// - CSS rules are never deleted, except by regenerateNames when renaming a class (removeRule +
//   addRule) that no band of this scale uses any more. A new class gets a copy of the source
//   band's rule declarations (addRule). Classes are only touched as single class names.

import { formatColour, interpolatePalette, parseColour, type Colour } from "../colour/colour.js";
import { isCssClassName, type CssDoc, type CssEdit } from "../cssdoc/cssdoc.js";
import type { JsonEdit } from "../jsondoc/edit.js";
import type { JsonPath, JsonValue } from "../types.js";
import { formatAuto, formatAutoValue, formatFmtDouble, type Band, type Scale } from "../scale/scale.js";

export type FileEdits = { file: string; json?: JsonEdit[]; css?: CssEdit[] }[];

export class ScaleOpError extends Error {
  override name = "ScaleOpError";
}
const refuse = (reason: string): never => {
  throw new ScaleOpError(reason);
};

type Obj = { [k: string]: JsonValue };
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Edits collected per file, in call order. */
class Out {
  private files = new Map<string, { json: JsonEdit[]; css: CssEdit[] }>();
  private at(file: string) {
    let f = this.files.get(file);
    if (!f) this.files.set(file, (f = { json: [], css: [] }));
    return f;
  }
  json(file: string, e: JsonEdit): void {
    this.at(file).json.push(e);
  }
  css(file: string, e: CssEdit): void {
    this.at(file).css.push(e);
  }
  result(): FileEdits {
    const out: FileEdits = [];
    for (const [file, { json, css }] of this.files) {
      if (json.length === 0 && css.length === 0) continue;
      out.push({ file, ...(json.length ? { json } : {}), ...(css.length ? { css } : {}) });
    }
    return out;
  }
}

// ---------------------------------------------------------------------------------------------
// helpers

const TOL = 1e-9;
/** x without floating-point noise (0.1 + 0.2 → 0.3). */
const tidy = (x: number) => Number(x.toPrecision(15));
const show = (x: number | undefined, open: string) => (x === undefined ? open : formatFmtDouble(x));

function bandAt(scale: Scale, i: number): Band {
  if (!Number.isInteger(i) || i < 0 || i >= scale.bands.length) refuse(`No band ${i} in this scale`);
  return scale.bands[i];
}

const rawOf = (b: Band): Obj => (isObj(b.raw) ? b.raw : {});
const rawAttrs = (b: Band): Obj => {
  const a = rawOf(b).attributes;
  return isObj(a) ? a : {};
};
/** The literal class written in the band, if any. */
const literalClass = (b: Band): string | undefined => {
  const c = rawAttrs(b).class;
  return typeof c === "string" && c !== "" ? c : undefined;
};
const literalQid = (b: Band): string | undefined => {
  const q = rawOf(b).qid;
  return typeof q === "string" && q !== "" ? q : undefined;
};

function noGenerator(scale: Scale, what: string): void {
  if (scale.kind === "isoline-generator") refuse(`A generated isoline scale has no bands to ${what}; edit startvalue / endvalue / interval instead`);
}
function isobandsOnly(scale: Scale, what: string): void {
  if (scale.kind !== "isoband") refuse(`Only isoband scales can ${what}`);
}

interface Pos { file: string; arr: JsonPath; index: number }

/**
 * Where the bands array is: every band must be an element of one array in one file, or bands
 * cannot be added or removed there.
 */
function bandsArray(scale: Scale): Pos[] {
  const pos = scale.bands.map((b) => {
    const last = b.origin.path[b.origin.path.length - 1];
    return typeof last === "number" ? { file: b.origin.file, arr: b.origin.path.slice(0, -1), index: last } : undefined;
  });
  const first = pos[0];
  const key = (p: Pos) => JSON.stringify([p.file, p.arr]);
  if (pos.some((p) => p === undefined) || pos.some((p) => key(p!) !== key(first!)))
    refuse("The bands of this scale come from different files or arrays (includes); add or remove bands in those files directly");
  return pos as Pos[];
}

/** The name a pattern gives to a band with these limits (isoband) or value (isoline). */
function nameBy(scale: Scale, pattern: string, lo: number | undefined, hi: number | undefined): string {
  return scale.kind === "isoband" ? formatAuto(pattern, lo, hi) : formatAutoValue(pattern, lo ?? 0);
}

const hasLimits = (scale: Scale, b: Band) => scale.kind !== "isoband" || b.lo !== undefined || b.hi !== undefined;
/** Both limits defined (R6: only such bands carry pattern names); isolines always. */
const closedLimits = (scale: Scale, lo: number | undefined, hi: number | undefined) => scale.kind !== "isoband" || (lo !== undefined && hi !== undefined);
const closed = (scale: Scale, b: Band) => closedLimits(scale, b.lo, b.hi);
const loOf = (scale: Scale, b: Band) => (scale.kind === "isoband" ? b.lo : b.value);
const hiOf = (scale: Scale, b: Band) => (scale.kind === "isoband" ? b.hi : b.value);

const cssUsable = (scale: Scale): scale is Scale & { cssDoc: CssDoc; cssFile: string } =>
  scale.cssDoc !== undefined && scale.cssFile !== undefined && !scale.cssDoc.issues.some((i) => i.code === "css-syntax");

const rulesOf = (doc: CssDoc, cls: string) => doc.rules.filter((r) => r.className === cls);
/** The declarations a class gets from its rules (later rules win, R17). */
function declsOf(doc: CssDoc | undefined, cls: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (doc === undefined || cls === undefined) return out;
  for (const r of rulesOf(doc, cls)) Object.assign(out, r.decls);
  return out;
}
/** A single class name usable in a CSS edit. */
const single = (cls: string | undefined): cls is string => cls !== undefined && isCssClassName(cls);

/** The class a band will have: its literal class, else the layer's autoclass for these limits. */
function effectiveClass(scale: Scale, literal: string | undefined, lo: number | undefined, hi: number | undefined): string | undefined {
  if (literal !== undefined) return literal;
  return scale.autoclass !== undefined ? nameBy(scale, scale.autoclass, lo, hi) : undefined;
}

/** Adds a rule copying `from`'s declarations for each class that has no rule yet. */
function ensureRules(out: Out, scale: Scale, from: string | undefined, classes: (string | undefined)[], added = new Set<string>()): void {
  if (!cssUsable(scale)) return;
  const decls = declsOf(scale.cssDoc, from);
  if (Object.keys(decls).length === 0) return;
  for (const cls of classes) {
    if (!single(cls) || added.has(cls) || rulesOf(scale.cssDoc, cls).length > 0) continue;
    added.add(cls);
    out.css(scale.cssFile, { op: "addRule", className: cls, decls: { ...decls } });
  }
}

/**
 * Moves CSS rules for bands whose class changes (`moves`: band → new class). For each new class
 * the old class's declarations (merged, R17) are added (addRule) or set on its existing rule
 * (setDecl); an old rule is removed only when no band of this scale uses the class afterwards and
 * it has exactly one rule. Refused when an old or new class is in `sharedClasses`, when one new
 * class would get two different styles, when a styled class would get a name that is not a valid
 * CSS class (e.g. decimal limits: `T_0_2,5`), or when a target rule is defined more than once.
 */
function moveClasses(out: Out, scale: Scale, moves: Map<Band, string | undefined>, sharedClasses: Set<string>): void {
  for (const [b, nc] of moves)
    for (const c of [b.className, nc])
      if (c !== undefined && sharedClasses.has(c)) refuse(`Class ${c} is used by another scale; renaming it would change that scale too`);
  if (!cssUsable(scale)) return;
  const doc = scale.cssDoc;
  const file = scale.cssFile;
  const finalUsed = new Set(scale.bands.map((b) => (moves.has(b) ? moves.get(b) : b.className)));
  const wanted = new Map<string, Record<string, string>>();
  for (const [b, nc] of moves) {
    if (!single(b.className)) continue;
    const decls = declsOf(doc, b.className);
    if (Object.keys(decls).length === 0) continue;
    if (!single(nc)) return refuse(`The new class name '${nc ?? ""}' of band ${b.qid ?? ""} is not a valid CSS class name; its style cannot follow it`);
    const prev = wanted.get(nc);
    if (prev !== undefined && JSON.stringify(prev) !== JSON.stringify(decls)) refuse(`Bands with different styles would get one class ${nc}`);
    wanted.set(nc, decls);
  }
  const removed = new Set<string>();
  for (const b of moves.keys()) {
    const old = b.className;
    if (!single(old) || finalUsed.has(old) || removed.has(old) || rulesOf(doc, old).length !== 1) continue;
    removed.add(old);
    out.css(file, { op: "removeRule", className: old });
  }
  for (const [nc, decls] of wanted) {
    const existing = removed.has(nc) ? 0 : rulesOf(doc, nc).length;
    if (existing > 1) refuse(`Rule .${nc} is defined ${existing} times in ${scale.css}; fix that first`);
    if (existing === 0) out.css(file, { op: "addRule", className: nc, decls });
    else {
      const have = declsOf(doc, nc);
      for (const [prop, value] of Object.entries(decls)) if (have[prop] !== value) out.css(file, { op: "setDecl", className: nc, prop, value });
    }
  }
}

function uniqueQid(scale: Scale, base: string): string {
  const used = new Set(scale.bands.map((b) => b.qid));
  for (let k = 0; ; k++) {
    // _b, _c, … _z, then _b2, _c2, …
    const q = `${base}_${String.fromCharCode(98 + (k % 25))}${k >= 25 ? Math.floor(k / 25) + 1 : ""}`;
    if (!used.has(q) && !used.has(q.replaceAll(".", ","))) return q;
  }
}

// ---------------------------------------------------------------------------------------------
// detectPattern

/** formatAuto's argument strings for a band (after `.` → `,`). */
function autoArgs(scale: Scale, b: Band): string[] {
  const s = (x: number | string) => (typeof x === "number" ? formatFmtDouble(x) : x).replaceAll(".", ",");
  if (scale.kind !== "isoband") return [s(b.value ?? 0)];
  return b.lo !== undefined ? [s(b.lo), s(b.hi ?? "inf")] : b.hi !== undefined ? [s("-inf"), s(b.hi)] : [s("nan"), s("nan")];
}

const escapeFmt = (s: string) => s.replaceAll("{", "{{").replaceAll("}", "}}");
function occurrences(s: string, sub: string): number[] {
  const out: number[] = [];
  for (let i = s.indexOf(sub); i >= 0; i = s.indexOf(sub, i + 1)) out.push(i);
  return out;
}

/** Patterns that give `name` from `args`: two placeholders first, then one. */
function candidates(name: string, args: string[]): string[] {
  const out: string[] = [];
  const [a0, a1] = args;
  if (a1 !== undefined)
    for (const p of occurrences(name, a0))
      for (const q of occurrences(name, a1))
        if (q >= p + a0.length)
          out.push(escapeFmt(name.slice(0, p)) + "{}" + escapeFmt(name.slice(p + a0.length, q)) + "{}" + escapeFmt(name.slice(q + a1.length)));
  for (const p of occurrences(name, a0)) out.push(escapeFmt(name.slice(0, p)) + "{}" + escapeFmt(name.slice(p + a0.length)));
  return out;
}

function detectOne(scale: Scale, nameOf: (b: Band) => string | undefined): string | undefined {
  // R6: only closed bands; open-ended and missing-value bands are usually named otherwise.
  const bands = scale.bands.filter((b) => closed(scale, b));
  if (bands.length === 0 || bands.some((b) => !nameOf(b))) return undefined;
  const first = bands[0];
  return candidates(nameOf(first)!, autoArgs(scale, first)).find((p) =>
    bands.every((b) => nameBy(scale, p, loOf(scale, b), hiOf(scale, b)) === nameOf(b)),
  );
}

/**
 * The `{}`-pattern the scale's qids / classes follow under formatAuto's rules (`.` → `,`,
 * `inf` / `-inf` / `nan` for missing limits), e.g. `Temperature_{}_{}`; undefined when neither
 * follows one. Every closed band (both limits; isolines: every band) must match; open-ended and
 * missing-value bands are ignored (R6). Two placeholders are preferred to one.
 */
export function detectPattern(scale: Scale): { qid?: string; className?: string } | undefined {
  if (scale.kind === "isoline-generator") return undefined;
  const qid = detectOne(scale, (b) => b.qid);
  const className = detectOne(scale, (b) => b.className);
  if (qid === undefined && className === undefined) return undefined;
  return { ...(qid !== undefined ? { qid } : {}), ...(className !== undefined ? { className } : {}) };
}

// ---------------------------------------------------------------------------------------------
// split / merge / insert / shift

/**
 * Splits isoband i [lo, hi) at `at` into [lo, at) and [at, hi). The new band copies band i's
 * object (attributes, class). When the scale's names follow a pattern (detectPattern), literal
 * qids / classes of both bands are renamed with it; otherwise the second band's qid is
 * `<qid>_b` (or the next free suffix) and its class is copied. A class that ends up without a
 * CSS rule (renamed, or auto) gets a copy of band i's rule.
 */
export function splitBand(scale: Scale, i: number, at: number): FileEdits {
  isobandsOnly(scale, "be split");
  const b = bandAt(scale, i);
  const pos = bandsArray(scale)[i];
  const raw = rawOf(b);
  if ("value" in raw) refuse("A single-value band cannot be split");
  if (!Number.isFinite(at) || !(at - (b.lo ?? -Infinity) > TOL && (b.hi ?? Infinity) - at > TOL))
    refuse(`${formatFmtDouble(at)} is not inside the band ${show(b.lo, "-inf")} … ${show(b.hi, "inf")}`);

  const out = new Out();
  const pat = detectPattern(scale);
  const second: Obj = structuredClone(raw);
  second.lolimit = at;
  if (b.hi === undefined) delete second.hilimit;
  out.json(pos.file, { op: "set", path: [...b.origin.path, "hilimit"], value: at });

  // R6: a closed piece takes the pattern name; an open-ended piece keeps the old name.
  const closed1 = closedLimits(scale, b.lo, at);
  const closed2 = closedLimits(scale, at, b.hi);
  const qid = literalQid(b);
  if (qid !== undefined) {
    if (pat?.qid !== undefined) {
      const q1 = closed1 ? nameBy(scale, pat.qid, b.lo, at) : qid;
      if (q1 !== qid) out.json(pos.file, { op: "set", path: [...b.origin.path, "qid"], value: q1 });
      second.qid = closed2 ? nameBy(scale, pat.qid, at, b.hi) : closed1 ? qid : uniqueQid(scale, qid);
    } else second.qid = uniqueQid(scale, qid);
  }

  let cls1 = literalClass(b);
  let cls2 = cls1;
  if (cls1 !== undefined && pat?.className !== undefined) {
    const old = cls1;
    if (closed1) cls1 = nameBy(scale, pat.className, b.lo, at);
    if (closed2) cls2 = nameBy(scale, pat.className, at, b.hi);
    if (cls1 !== old) out.json(pos.file, { op: "set", path: [...b.origin.path, "attributes", "class"], value: cls1 });
    (second.attributes as Obj).class = cls2!;
  }
  ensureRules(out, scale, b.className, [effectiveClass(scale, cls1, b.lo, at), effectiveClass(scale, cls2, at, b.hi)]);

  out.json(pos.file, { op: "insert", path: pos.arr, index: pos.index + 1, value: second });
  return out.result();
}

/**
 * Merges isobands i and i+1 into band i with limits [lo_i, hi_{i+1}); band i keeps its colour
 * and attributes, band i+1 is removed. Literal names are renamed by the scale's pattern, if any.
 */
export function mergeBands(scale: Scale, i: number): FileEdits {
  isobandsOnly(scale, "be merged");
  const a = bandAt(scale, i);
  if (i + 1 >= scale.bands.length) refuse(`Band ${i} is the last band; there is nothing to merge it with`);
  const c = scale.bands[i + 1];
  const pos = bandsArray(scale);
  if ("value" in rawOf(a) || "value" in rawOf(c)) refuse("Single-value bands cannot be merged");
  const lo = a.lo;
  const hi = c.hi;
  if ((lo ?? -Infinity) - (hi ?? Infinity) > TOL)
    refuse(`The merged band would be inverted (${show(lo, "-inf")} above ${show(hi, "inf")})`);

  const out = new Out();
  const file = pos[i].file;
  const pat = detectPattern(scale);
  if (hi === undefined) {
    if ("hilimit" in rawOf(a)) out.json(file, { op: "remove", path: [...a.origin.path, "hilimit"] });
  } else out.json(file, { op: "set", path: [...a.origin.path, "hilimit"], value: hi });
  // R6: an open-ended result keeps band i's names.
  const named = closedLimits(scale, lo, hi);
  if (named && literalQid(a) !== undefined && pat?.qid !== undefined)
    out.json(file, { op: "set", path: [...a.origin.path, "qid"], value: nameBy(scale, pat.qid, lo, hi) });
  let cls = literalClass(a);
  if (named && cls !== undefined && pat?.className !== undefined) {
    cls = nameBy(scale, pat.className, lo, hi);
    out.json(file, { op: "set", path: [...a.origin.path, "attributes", "class"], value: cls });
  }
  ensureRules(out, scale, a.className, [effectiveClass(scale, cls, lo, hi)]);
  out.json(file, { op: "remove", path: c.origin.path });
  return out.result();
}

/**
 * Inserts a new band before band i (i = number of bands appends). Isobands take `lo` / `hi`
 * (or `value`), isolines `value`. The band copies the neighbouring band's attributes except
 * its class; it is named by the scale's pattern unless all bands are auto-named. `colour`
 * (fill for isobands, stroke for isolines, written as hex) goes into the class rule when the
 * band has a class in the CSS file (a new rule copies the neighbour's), else inline.
 */
export function insertBand(scale: Scale, i: number, band: { lo?: number; hi?: number; value?: number; colour?: string }): FileEdits {
  noGenerator(scale, "insert into");
  const n = scale.bands.length;
  if (n === 0) refuse("The scale has no bands to place the new one next to");
  if (!Number.isInteger(i) || i < 0 || i > n) refuse(`Index out of range: ${i}`);
  const pos = bandsArray(scale);
  const index = i < n ? pos[i].index : pos[n - 1].index + 1;
  const neighbour = scale.bands[i < n ? i : n - 1];
  for (const x of [band.lo, band.hi, band.value]) if (x !== undefined && !Number.isFinite(x)) refuse("Limits must be finite numbers");

  let lo: number | undefined;
  let hi: number | undefined;
  const obj: Obj = {};
  if (scale.kind === "isoband") {
    if (band.value !== undefined) lo = hi = band.value;
    else ({ lo, hi } = band);
    if (lo === undefined && hi === undefined) refuse("A new isoband needs a limit or a value");
    if ((lo ?? -Infinity) - (hi ?? Infinity) > TOL) refuse(`lolimit ${show(lo, "-inf")} is above hilimit ${show(hi, "inf")}`);
  } else {
    if (band.value === undefined) refuse("A new isoline needs a value");
    lo = hi = band.value;
  }

  // R6: an open-ended new band gets no pattern name.
  const pat = closedLimits(scale, lo, hi) ? detectPattern(scale) : undefined;
  if (pat?.qid !== undefined && !scale.bands.every((b) => b.autoQid)) obj.qid = nameBy(scale, pat.qid, lo, hi);
  if (scale.kind === "isoband" && band.value !== undefined) obj.value = band.value;
  else if (scale.kind === "isoband") {
    if (lo !== undefined) obj.lolimit = lo;
    if (hi !== undefined) obj.hilimit = hi;
  } else obj.value = band.value!;

  const attrs: Obj = structuredClone(rawAttrs(neighbour));
  delete attrs.class;
  if (pat?.className !== undefined && !scale.bands.every((b) => b.autoClass)) attrs.class = nameBy(scale, pat.className, lo, hi);
  const cls = effectiveClass(scale, literalOrUndef(attrs.class), lo, hi);
  const prop = scale.kind === "isoband" ? "fill" : "stroke";

  const out = new Out();
  if (cls !== undefined && band.colour !== undefined && scale.cssDoc !== undefined && !cssUsable(scale))
    refuse(`${scale.css ?? "The CSS file"} has a syntax error; fix it before giving the new band a colour`);
  const inCss = single(cls) && cssUsable(scale);
  let colour: string | undefined;
  if (band.colour !== undefined) colour = colourText(band.colour, undefined);
  if (inCss && colour !== undefined) {
    const doc = scale.cssDoc!;
    const existing = rulesOf(doc, cls);
    if (existing.length === 0) {
      out.css(scale.cssFile!, { op: "addRule", className: cls, decls: { ...declsOf(doc, neighbour.className), [prop]: colour } });
    } else {
      if (existing.length > 1) refuse(`Rule .${cls} is defined ${existing.length} times in ${scale.css}; fix that first`);
      if (scale.bands.some((b) => b.className === cls)) refuse(`Class ${cls} is used by another band; its colour cannot be set for the new band alone`);
      out.css(scale.cssFile!, { op: "setDecl", className: cls, prop, value: colour });
    }
    delete attrs[prop];
  } else {
    if (inCss) ensureRules(out, scale, neighbour.className, [cls]);
    if (colour !== undefined) attrs[prop] = colour;
  }
  if (Object.keys(attrs).length > 0) obj.attributes = attrs;
  out.json(pos[0].file, { op: "insert", path: pos[0].arr, index, value: obj });
  return out.result();
}

const literalOrUndef = (v: JsonValue | undefined) => (typeof v === "string" && v !== "" ? v : undefined);

/**
 * Adds `delta` to the limits (isolines: values) of bands from..to-1 (band indices, default all).
 * For a partial shift the touching limit of a neighbouring band outside the range moves too, so
 * no gap or overlap appears; refused if a band would become inverted. Literal qids / classes are
 * not renamed (regenerateNames does that); classes made by autoclass change with the limits, so
 * their CSS rules are moved as in regenerateNames (refused for a class in `sharedClasses`, or a
 * new name that is not a valid CSS class).
 */
export function shiftLimits(scale: Scale, delta: number, from = 0, to = scale.bands.length, sharedClasses: Set<string> = new Set()): FileEdits {
  noGenerator(scale, "shift");
  if (!Number.isFinite(delta)) refuse("The shift must be a finite number");
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > scale.bands.length || from > to)
    refuse(`Band range out of range: ${from}…${to}`);
  const inRange = scale.bands.slice(from, to);
  const out = new Out();
  // new limits per moved band (isolines: lo = hi = value)
  const moved = new Map<Band, { lo: number | undefined; hi: number | undefined }>();
  const set = (b: Band, key: string, v: number) => {
    out.json(b.origin.file, { op: "set", path: [...b.origin.path, key], value: tidy(v) });
    const m = moved.get(b) ?? { lo: loOf(scale, b), hi: hiOf(scale, b) };
    if (key !== "hilimit") m.lo = tidy(v);
    if (key !== "lolimit") m.hi = tidy(v);
    moved.set(b, m);
  };
  const check = (b: Band, lo: number | undefined, hi: number | undefined) => {
    if ((lo ?? -Infinity) - (hi ?? Infinity) > TOL)
      refuse(`Band ${b.qid ?? ""} would be inverted: lolimit ${show(lo, "-inf")} above hilimit ${show(hi, "inf")}`);
  };

  for (const b of inRange) {
    const raw = rawOf(b);
    if (scale.kind !== "isoband" || "value" in raw) {
      set(b, "value", (scale.kind === "isoband" ? (b.lo ?? 0) : (b.value ?? 0)) + delta);
      continue;
    }
    if (b.lo !== undefined && "lolimit" in raw) set(b, "lolimit", b.lo + delta);
    if (b.hi !== undefined && "hilimit" in raw) set(b, "hilimit", b.hi + delta);
  }
  if (scale.kind === "isoband" && (from > 0 || to < scale.bands.length)) {
    const near = (x: number | undefined, y: number | undefined) => x !== undefined && y !== undefined && Math.abs(x - y) <= TOL;
    const ranged = inRange.filter((b) => !("value" in rawOf(b)));
    for (const b of scale.bands) {
      if (inRange.includes(b) || "value" in rawOf(b)) continue;
      let lo = b.lo;
      let hi = b.hi;
      if (ranged.some((r) => near(r.lo, b.hi))) set(b, "hilimit", (hi = b.hi! + delta));
      if (ranged.some((r) => near(r.hi, b.lo))) set(b, "lolimit", (lo = b.lo! + delta));
      check(b, lo, hi);
    }
  }
  // Auto classes follow the limits: their rules must follow too.
  const moves = new Map<Band, string | undefined>();
  if (scale.autoclass !== undefined)
    for (const [b, m] of moved) {
      if (!b.autoClass) continue;
      const nc = nameBy(scale, scale.autoclass, m.lo, m.hi);
      if (nc !== b.className) moves.set(b, nc);
    }
  moveClasses(out, scale, moves, sharedClasses);
  return out.result();
}

// ---------------------------------------------------------------------------------------------
// regenerateNames

/**
 * Renames qids / classes by `pattern` (formatAuto rules). When every band is auto-named the
 * layer's autoqid / autoclass is changed, which renames every band, open-ended and missing-value
 * ones included (server semantics). Otherwise literal names are written into the closed bands
 * only (R6); open-ended bands keep their names. Renamed classes move their CSS rules
 * (moveClasses: removeRule + addRule, or setDecl onto an existing rule). Refused when the result
 * has duplicate qids, or by moveClasses (shared classes from the caller's usage index, styles
 * that would collide, invalid class names).
 */
export function regenerateNames(
  scale: Scale,
  pattern: { qid?: string; className?: string },
  sharedClasses: Set<string> = new Set(),
): FileEdits {
  noGenerator(scale, "rename");
  const out = new Out();
  const layer = scale.layerOrigin;
  const name = (p: string, b: Band) => nameBy(scale, p, loOf(scale, b), hiOf(scale, b));
  // Literal names: closed bands only (R6). A changed layer pattern renames every auto band.
  const literalTargets = scale.bands.filter((b) => closed(scale, b));

  if (pattern.qid !== undefined) {
    const p = pattern.qid;
    const allAuto = scale.bands.every((b) => b.autoQid);
    const targets = allAuto ? scale.bands : literalTargets;
    const finalQids = scale.bands.map((b) => (targets.includes(b) ? name(p, b) : b.qid));
    const seen = new Set<string>();
    for (const q of finalQids) {
      if (q === undefined || q === "") continue;
      if (seen.has(q)) refuse(`The pattern gives a duplicate qid '${q}'`);
      seen.add(q);
    }
    if (allAuto) {
      if (scale.autoqid !== p) out.json(layer.file, { op: "set", path: [...layer.path, "autoqid"], value: p });
    } else
      for (const b of targets)
        if (b.autoQid || literalQid(b) !== name(p, b)) out.json(b.origin.file, { op: "set", path: [...b.origin.path, "qid"], value: name(p, b) });
  }

  if (pattern.className !== undefined) {
    const p = pattern.className;
    const allAuto = scale.bands.every((b) => b.autoClass);
    const targets = allAuto ? scale.bands : literalTargets;
    const moves = new Map<Band, string | undefined>();
    for (const b of targets) if (b.className !== name(p, b)) moves.set(b, name(p, b));
    if (allAuto) {
      if (scale.autoclass !== p) out.json(layer.file, { op: "set", path: [...layer.path, "autoclass"], value: p });
    } else
      for (const [b, nc] of moves) out.json(b.origin.file, { op: "set", path: [...b.origin.path, "attributes", "class"], value: nc! });
    moveClasses(out, scale, moves, sharedClasses);
  }
  return out.result();
}

// ---------------------------------------------------------------------------------------------
// colours

/** The text for a new colour: kept in the old value's style (R9 for alpha), hex when there is none. */
function colourText(c: Colour | string, old: string | undefined): string {
  const col = typeof c === "string" ? parseColour(c) : c;
  if (col.kind === "opaque") refuse(`Not a colour: ${col.source}`);
  if (col.kind !== "rgba") return col.source.trim();
  return old === undefined ? formatColour(col, "hex") : formatColour({ ...col, source: old }, "keep");
}

/** The class whose rule supplies `prop` (the last such rule among the band's classes). */
function winningClass(doc: CssDoc, b: Band, prop: string): string | undefined {
  const tokens = new Set((b.className ?? "").split(/\s+/).filter((t) => t !== ""));
  let cls: string | undefined;
  for (const r of doc.rules) if (r.className !== undefined && tokens.has(r.className) && prop in r.decls) cls = r.className;
  return cls;
}

/**
 * Writes colours where each band's colour lives: the class rule (setDecl) when it comes from
 * CSS, else the band's `attributes` (also for a colour inherited from the layer). With `exclusive`,
 * refused when a class rule also colours a band that is not being given the same colour.
 */
function writeColours(scale: Scale, assign: Map<Band, Colour | string>, prop: "fill" | "stroke", exclusive: boolean): FileEdits {
  const out = new Out();
  const byClass = new Map<string, string>();
  for (const [b, c] of assign) {
    const source = prop === "fill" ? b.colourSource : b.strokeSource;
    if (source !== "css" && b.attributesIncluded) refuse("The band's attributes come from an include; edit that file");
    if (source === "css" && scale.cssDoc !== undefined && scale.cssFile !== undefined) {
      const cls = winningClass(scale.cssDoc, b, prop)!;
      const rules = rulesOf(scale.cssDoc, cls);
      if (rules.length > 1) refuse(`Rule .${cls} is defined ${rules.length} times in ${scale.css}; fix that first`);
      const value = colourText(c, rules[0].decls[prop]);
      const prev = byClass.get(cls);
      if (prev !== undefined && prev !== value) refuse(`Class ${cls} is shared by several bands; they cannot get different colours`);
      if (exclusive) {
        const others = scale.bands.filter((o) => !assign.has(o) && (prop === "fill" ? o.colourSource : o.strokeSource) === "css" && winningClass(scale.cssDoc!, o, prop) === cls);
        if (others.length > 0) refuse(`Class ${cls} is shared with bands outside the range; their colour would change too`);
      }
      if (prev === undefined) out.css(scale.cssFile, { op: "setDecl", className: cls, prop, value });
      byClass.set(cls, value);
    } else {
      const old = source === "inline" ? b.attributes[prop] : undefined;
      out.json(b.origin.file, { op: "set", path: [...b.origin.path, "attributes", prop], value: colourText(c, old) });
    }
  }
  return out.result();
}

const colourProp = (scale: Scale): "fill" | "stroke" => (scale.kind === "isoband" ? "fill" : "stroke");
const byValue = (scale: Scale) => (a: Band, b: Band) =>
  (loOf(scale, a) ?? -Infinity) - (loOf(scale, b) ?? -Infinity) || (hiOf(scale, a) ?? Infinity) - (hiOf(scale, b) ?? Infinity);

function parseStops(stops: string[]): Colour[] {
  const cols = stops.map(parseColour);
  if (cols.length < 1) refuse("A palette needs at least one colour");
  for (const c of cols) if (c.kind !== "rgba" && c.kind !== "transparent") refuse(`Not a palette colour: ${c.source}`);
  return cols;
}

/**
 * Colours bands from..to-1 (band indices, default all; bands without limits are skipped) by
 * interpolating `stops` in OKLCH, in order of value. Fill for isobands, stroke for isolines,
 * written where each band's colour lives (see writeColours); refused when a class rule would
 * have to carry two colours.
 */
export function applyPalette(scale: Scale, stops: string[], opts: { from?: number; to?: number } = {}): FileEdits {
  noGenerator(scale, "colour");
  const cols = parseStops(stops);
  const from = opts.from ?? 0;
  const to = opts.to ?? scale.bands.length;
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > scale.bands.length || from > to)
    refuse(`Band range out of range: ${from}…${to}`);
  const bands = scale.bands.slice(from, to).filter((b) => hasLimits(scale, b)).sort(byValue(scale));
  if (bands.length === 0) return [];
  const palette = bands.length === 1 ? [cols[0]] : cols.length === 1 ? bands.map(() => cols[0]) : interpolatePalette(cols, bands.length);
  return writeColours(scale, new Map(bands.map((b, k) => [b, palette[k]])), colourProp(scale), true);
}

/** Relative position (0…1) of each band's midpoint; open bands get the width of the nearest closed band. */
function positions(scale: Scale): Map<Band, number> {
  const bands = scale.bands.filter((b) => hasLimits(scale, b)).sort(byValue(scale));
  const closed = (b: Band) => loOf(scale, b) !== undefined && hiOf(scale, b) !== undefined;
  const ext = bands.map((b, k) => {
    let lo = loOf(scale, b);
    let hi = hiOf(scale, b);
    if (lo === undefined || hi === undefined) {
      let w = 1;
      for (let d = 1; d < bands.length; d++) {
        const nb = [bands[k - d], bands[k + d]].find((x) => x !== undefined && closed(x));
        if (nb) {
          w = hiOf(scale, nb)! - loOf(scale, nb)! || 1;
          break;
        }
      }
      if (lo === undefined) lo = hi! - w;
      else hi = lo + w;
    }
    return [lo as number, hi as number] as const;
  });
  const min = Math.min(...ext.map((e) => e[0]));
  const max = Math.max(...ext.map((e) => e[1]));
  return new Map(bands.map((b, k) => [b, max > min ? ((ext[k][0] + ext[k][1]) / 2 - min) / (max - min) : 0.5]));
}

/**
 * Copies `source`'s colours onto `target`: each target band takes the colour of the source band
 * whose midpoint is nearest in relative position (midpoints scaled to each scale's range). Written
 * as applyPalette does.
 */
export function copyPalette(target: Scale, source: Scale): FileEdits {
  noGenerator(target, "colour");
  const sp = colourProp(source);
  const src = [...positions(source)].filter(([b]) => b[sp]?.kind === "rgba");
  if (src.length === 0) refuse("The source scale has no colours to copy");
  const assign = new Map<Band, Colour>();
  for (const [b, r] of positions(target)) {
    let best = src[0];
    for (const s of src) if (Math.abs(s[1] - r) < Math.abs(best[1] - r) - TOL) best = s;
    assign.set(b, best[0][sp]!);
  }
  return writeColours(target, assign, colourProp(target), true);
}

/**
 * Sets band i's fill or stroke where it lives (a CSS rule — which also colours other bands using
 * that class — or the band's attributes), in the old value's style.
 */
export function setBandColour(scale: Scale, i: number, colour: string, which: "fill" | "stroke"): FileEdits {
  noGenerator(scale, "colour");
  const b = bandAt(scale, i);
  if (parseColour(colour).kind === "opaque") refuse(`Not a colour: ${colour}`);
  return writeColours(scale, new Map([[b, colour]]), which, false);
}

/**
 * Sets band i's stroke-width where it lives: the class rule that supplies it (setDecl; that rule
 * also applies to the other bands using the class), else the band's `attributes` (also when it is
 * inherited from the layer or not set). Refused for an empty value, an included `attributes`, or a
 * class rule defined more than once.
 */
export function setBandStrokeWidth(scale: Scale, i: number, value: string): FileEdits {
  noGenerator(scale, "style");
  const b = bandAt(scale, i);
  const v = value.trim();
  if (v === "" || /[;{}]/.test(v)) refuse(`Not a stroke-width: '${value}'`);
  const out = new Out();
  if (b.strokeWidthSource === "css" && scale.cssDoc !== undefined && scale.cssFile !== undefined) {
    const cls = winningClass(scale.cssDoc, b, "stroke-width")!;
    const rules = rulesOf(scale.cssDoc, cls);
    if (rules.length > 1) refuse(`Rule .${cls} is defined ${rules.length} times in ${scale.css}; fix that first`);
    out.css(scale.cssFile, { op: "setDecl", className: cls, prop: "stroke-width", value: v });
  } else {
    if (b.attributesIncluded) refuse("The band's attributes come from an include; edit that file");
    const hasAttrs = isObj(rawOf(b).attributes);
    out.json(b.origin.file, hasAttrs
      ? { op: "set", path: [...b.origin.path, "attributes", "stroke-width"], value: v }
      : { op: "set", path: [...b.origin.path, "attributes"], value: { "stroke-width": v } });
  }
  return out.result();
}

// ---------------------------------------------------------------------------------------------
// generator

const GENERATOR_KEYS = ["startvalue", "endvalue", "interval"];

/**
 * Edits a generated isoline scale's `startvalue` / `endvalue` / `interval` in place, with the
 * checks of IsolineLayer generate_isoline_range (start ≤ end, interval > 0, finite, at most
 * 10000 steps).
 */
export function setGenerator(scale: Scale, key: string, value: number): FileEdits {
  if (scale.kind !== "isoline-generator" || scale.generator === undefined || scale.generatorOrigin === undefined)
    refuse("Not a generated isoline scale");
  if (!GENERATOR_KEYS.includes(key)) refuse(`Unknown generator setting '${key}' (use ${GENERATOR_KEYS.join(", ")})`);
  if (!Number.isFinite(value)) refuse(`${key} must be a finite number`);
  const g = { ...scale.generator!, [key]: value };
  const num = (k: string) => (typeof g[k] === "number" ? (g[k] as number) : undefined);
  const start = num("startvalue");
  const end = num("endvalue");
  const interval = num("interval");
  if (start !== undefined && end !== undefined && start > end) refuse(`startvalue ${start} would be above endvalue ${end}`);
  if (interval !== undefined && interval <= 0) refuse("interval must be positive");
  if (start !== undefined && end !== undefined && interval !== undefined && (end - start) / interval > 10000)
    refuse("The range would have more than 10000 steps");
  const o = scale.generatorOrigin!;
  return [{ file: o.file, json: [{ op: "set", path: [...o.path, key], value }] }];
}
