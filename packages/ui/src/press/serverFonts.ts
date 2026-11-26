// The SmartMet Server's fonts in the browser: the files fontconfig picks for each family the page uses (GET
// /api/fonts), added to document.fonts under the family name the page asks for, so the canvas draws and
// measures text as the server does. Loaded once per family for the browser session.

import type { FontFacesDto } from "@smartmet-layer-editor/server/dto";
import { api, getBlob } from "../api";

const settled = new Map<string, Promise<boolean>>();

async function loadFamily(family: string, dto: FontFacesDto): Promise<boolean> {
  if (typeof FontFace === "undefined" || typeof document === "undefined" || !document.fonts) return false;
  const faces = dto.faces.filter((f) => f.family === family);
  if (faces.length === 0) return false;
  let ok = false;
  for (const f of faces) {
    const r = await getBlob("/api/fonts/file", { id: f.id });
    if (!r.ok) continue;
    try {
      const face = new FontFace(family, await r.value.arrayBuffer(), { weight: f.weight, style: f.style });
      await face.load();
      document.fonts.add(face);
      ok = true;
    } catch { /* a file the browser cannot use */ }
  }
  return ok;
}

/** Loads the server's fonts of these families; resolves with the families that could not be loaded. */
export async function loadServerFonts(families: string[]): Promise<string[]> {
  const todo = families.filter((f) => !settled.has(f));
  if (todo.length > 0) {
    const dto = api<FontFacesDto>("/api/fonts", { families: JSON.stringify(todo) }).catch(() => ({ faces: [], unresolved: todo }) as FontFacesDto);
    for (const f of todo) settled.set(f, dto.then((d) => loadFamily(f, d)).catch(() => false));
  }
  const results = await Promise.all(families.map(async (f) => [f, await settled.get(f)!] as const));
  return results.filter(([, ok]) => !ok).map(([f]) => f);
}
