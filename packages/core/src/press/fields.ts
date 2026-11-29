// The form fields of documented settings, for the press property panel.

import { layerSchema, structSchema, typeForms, type SettingDoc } from "../schema/schema.js";

export type FieldKind =
  | { kind: "number"; integer: boolean }
  | { kind: "bool" }
  /** docs: a description per value; other: values outside the list are allowed */
  | { kind: "enum"; values: string[]; docs?: Record<string, string>; other?: boolean }
  | { kind: "string" }
  /** an object of a documented structure: a nested form */
  | { kind: "struct"; struct: string }
  /** anything else (arrays, free objects, mixed types): edited as JSON text */
  | { kind: "json" };

/** The quoted or code words before "else throws" in a doc: `"rgb"` or `"cmyk"`, else throws → rgb, cmyk. */
export function enumValues(doc: string): string[] | undefined {
  const m = /^(.*?)(?:,\s*)?else throws/i.exec(doc);
  if (!m) return undefined;
  const words = [...m[1]!.matchAll(/`"?([^`"]+)"?`/g)].map((w) => w[1]!.trim());
  return words.length >= 2 ? [...new Set(words)] : undefined;
}

export function fieldKind(d: SettingDoc): FieldKind {
  // The WMS reference marks types as "(string)" or "_string_": the bare type counts.
  if (d.values?.length) return { kind: "enum", values: d.values.map((v) => v.value), docs: Object.fromEntries(d.values.map((v) => [v.value, v.doc])), ...(d.other ? { other: true } : {}) };
  const t = (d.type ?? "").replace(/[()_*]/g, "").trim().toLowerCase();
  const forms = typeForms(d.type);
  if (forms.object && !forms.array) return { kind: "struct", struct: forms.object };
  if (t === "number" || t === "double" || t === "float") return { kind: "number", integer: false };
  if (t === "int" || t === "number (int)" || t === "integer") return { kind: "number", integer: true };
  if (t === "bool" || t === "boolean") return { kind: "bool" };
  if (t === "string") {
    const v = enumValues(d.doc);
    return v ? { kind: "enum", values: v } : { kind: "string" };
  }
  return { kind: "json" };
}

/** Settings every layer has (Dali Layer), shown when a layer type does not document them itself. */
const CSS_SETTING: SettingDoc = { name: "css", type: "string",
  doc: "A stylesheet of the layer, e.g. /customers/<customer>/layers/<name>.css: its rules style the classes of the layer's texts and shapes." };

/** Settings shown for a layer type in the panel: its own documented settings, then `css` and `condition`. */
export function panelSettings(layerType: string): SettingDoc[] {
  const own = Object.values(layerSchema(layerType)?.settings ?? {}).filter((d) => !["layer_type", "qid", "tag", "layers", "attributes"].includes(d.name));
  const cond = structSchema("Press condition") ? [{ name: "condition", type: "Press condition", doc: "The layer is generated only when this holds (press-layers.md §9.6)." }] : [];
  return [...own, ...[CSS_SETTING, ...cond].filter((c) => !own.some((o) => o.name === c.name))];
}

/** The settings of a structure, in documentation order. */
export const structSettings = (name: string): SettingDoc[] => Object.values(structSchema(name)?.settings ?? {});
