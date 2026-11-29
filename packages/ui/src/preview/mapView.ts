// The box (EPSG:3857 x1,y1,x2,y2) of the WMS preview's map, moved by dragging and zooming the image.

export type Bbox = [number, number, number, number];

export function parseBbox(s: string | null | undefined): Bbox | undefined {
  if (!s) return undefined;
  const b = s.split(",").map(Number);
  return b.length === 4 && b.every(Number.isFinite) && b[2]! > b[0]! && b[3]! > b[1]! ? (b as Bbox) : undefined;
}

/** Centimetre precision is plenty for a Mercator box. */
export const fmtBbox = (b: Bbox): string => b.map((v) => String(Math.round(v * 100) / 100)).join(",");

/** The box after dragging the map content by (dx, dy) pixels of an image w x h pixels large. */
export function panBbox(b: Bbox, dx: number, dy: number, w: number, h: number): Bbox {
  const sx = (b[2] - b[0]) / w, sy = (b[3] - b[1]) / h;
  return [b[0] - dx * sx, b[1] + dy * sy, b[2] - dx * sx, b[3] + dy * sy];
}

/** The box zoomed in by `factor` (< 1 zooms out) keeping the point at (fx, fy) of the image (0..1 from the top left). */
export function zoomBbox(b: Bbox, factor: number, fx: number, fy: number): Bbox {
  const w = b[2] - b[0], h = b[3] - b[1];
  const px = b[0] + fx * w, py = b[3] - fy * h;
  const nw = w / factor, nh = h / factor;
  const x1 = px - fx * nw, y2 = py + fy * nh;
  return [x1, y2 - nh, x1 + nw, y2];
}
