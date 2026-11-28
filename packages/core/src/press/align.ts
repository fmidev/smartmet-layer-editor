// Align and distribute on the press canvas: how far each selected item moves, in page units, from the boxes the
// items have on the page. Several items align to their outer box, one item to the page.

export interface AlignBox { qid: string; x: number; y: number; w: number; h: number }
export type AlignHow = "left" | "hcenter" | "right" | "top" | "vcenter" | "bottom" | "hdistribute" | "vdistribute";

const round = (v: number): number => Math.round(v * 10) / 10 + 0; // + 0: never -0

/** The move (dx, dy) of each item, by qid. Distributing needs three items; fewer stay put. */
export function alignDeltas(boxes: AlignBox[], how: AlignHow, page: { x: number; y: number; w: number; h: number }): Record<string, [number, number]> {
  const out: Record<string, [number, number]> = {};
  for (const b of boxes) out[b.qid] = [0, 0];
  if (boxes.length === 0) return out;
  if (how === "hdistribute" || how === "vdistribute") {
    if (boxes.length < 3) return out;
    const h = how === "hdistribute";
    const pos = (b: AlignBox) => (h ? b.x : b.y), size = (b: AlignBox) => (h ? b.w : b.h);
    const sorted = [...boxes].sort((p, q) => pos(p) - pos(q));
    const first = sorted[0]!, last = sorted[sorted.length - 1]!;
    const span = pos(last) + size(last) - pos(first);
    const gap = (span - sorted.reduce((s, b) => s + size(b), 0)) / (sorted.length - 1);
    let at = pos(first);
    for (const b of sorted) {
      const d = round(at - pos(b));
      out[b.qid] = h ? [d, 0] : [0, d];
      at += size(b) + gap;
    }
    return out;
  }
  const frame = boxes.length === 1 ? page : (() => {
    const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y));
    return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
  })();
  for (const b of boxes) {
    switch (how) {
      case "left": out[b.qid] = [round(frame.x - b.x), 0]; break;
      case "right": out[b.qid] = [round(frame.x + frame.w - (b.x + b.w)), 0]; break;
      case "hcenter": out[b.qid] = [round(frame.x + frame.w / 2 - (b.x + b.w / 2)), 0]; break;
      case "top": out[b.qid] = [0, round(frame.y - b.y)]; break;
      case "bottom": out[b.qid] = [0, round(frame.y + frame.h - (b.y + b.h))]; break;
      case "vcenter": out[b.qid] = [0, round(frame.y + frame.h / 2 - (b.y + b.h / 2))]; break;
    }
  }
  return out;
}

/**
 * A drag (dx, dy) of the moving box snapped: per axis, the edge or centre of the box nearest to one of the lines
 * (xs vertical, ys horizontal) within tol moves onto it; gx, gy name the line snapped to (for a guide).
 */
export function snapDelta(box: AlignBox, dx: number, dy: number, xs: number[], ys: number[], tol: number): { dx: number; dy: number; gx?: number; gy?: number } {
  const axis = (start: number, size: number, d: number, lines: number[]): { d: number; g?: number } => {
    let best: { diff: number; g: number } | undefined;
    for (const p of [start + d, start + size / 2 + d, start + size + d])
      for (const g of lines) {
        const diff = g - p;
        if (Math.abs(diff) <= tol && (!best || Math.abs(diff) < Math.abs(best.diff))) best = { diff, g };
      }
    return best ? { d: d + best.diff, g: best.g } : { d };
  };
  const x = axis(box.x, box.w, dx, xs), y = axis(box.y, box.h, dy, ys);
  return { dx: x.d, dy: y.d, ...(x.g !== undefined ? { gx: x.g } : {}), ...(y.g !== undefined ? { gy: y.g } : {}) };
}
