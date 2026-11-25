// Polygon editing of a shaped textblock (press-layers.md §6 `shape`) on the selection overlay: a handle on each
// corner (drag moves it, Alt-click removes it while more than 3 remain) and one in the middle of each edge
// (drag adds a corner there). The page is rendered again after the save; meanwhile the outline follows the pointer.

import { useEffect, useRef, useState, type PointerEvent } from "react";
import { useHelpTopic } from "../help/Help";

export type Pt = [number, number];

export interface PressShapeProps {
  /** the polygon in layer coordinates, as in the product file */
  points: Pt[];
  /** a layer point in overlay (page) coordinates */
  toPage: (p: Pt) => Pt;
  /** a pointer movement in screen pixels as a vector in layer units */
  toLayerVector: (sx: number, sy: number) => Pt;
  /** the handle size in overlay units (about 10 screen pixels) */
  size: number;
  disabled?: boolean;
  /** saves the polygon; false (a refused or failed save) puts the outline back */
  onCommit: (points: Pt[], label: string) => Promise<boolean> | void;
}

export function PressShape({ points, toPage, toLayerVector, size, disabled, onCommit }: PressShapeProps) {
  useHelpTopic("press-polygon");
  const [live, setLive] = useState<Pt[]>();
  const cleanup = useRef<(() => void) | undefined>(undefined);
  useEffect(() => () => cleanup.current?.(), []);
  useEffect(() => setLive(undefined), [points]);
  const pts = live ?? points;
  const page = pts.map(toPage);

  /** Drags corner i of `start` (a new corner is committed even when not moved). */
  const drag = (e: PointerEvent<SVGElement>, start: Pt[], i: number, label: string, added: boolean) => {
    e.stopPropagation();
    e.preventDefault();
    const from = { x: e.clientX, y: e.clientY }, base = start[i]!;
    let now = start, moved = false;
    setLive(start);
    const move = (ev: globalThis.PointerEvent) => {
      const sx = ev.clientX - from.x, sy = ev.clientY - from.y;
      if (!moved && Math.hypot(sx, sy) < 2) return;
      moved = true;
      const [dx, dy] = toLayerVector(sx, sy);
      now = start.map((p, j) => (j === i ? [base[0] + dx, base[1] + dy] : p));
      setLive(now);
    };
    const up = () => {
      cleanup.current?.();
      if (!moved && !added) { setLive(undefined); return; }
      void Promise.resolve(onCommit(now, label)).then((ok) => { if (ok === false) setLive(undefined); });
    };
    cleanup.current = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); cleanup.current = undefined; };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  const onCorner = (e: PointerEvent<SVGElement>, i: number) => {
    if (disabled || e.button !== 0) return;
    if (e.altKey) {
      e.stopPropagation();
      if (points.length > 3) onCommit(points.filter((_, j) => j !== i), "Remove a shape corner");
      return;
    }
    drag(e, points, i, "Move a shape corner", false);
  };
  const onEdge = (e: PointerEvent<SVGElement>, i: number) => {
    if (disabled || e.button !== 0) return;
    const a = points[i]!, b = points[(i + 1) % points.length]!;
    const next: Pt[] = [...points.slice(0, i + 1), [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], ...points.slice(i + 1)];
    drag(e, next, i + 1, "Add a shape corner", true);
  };

  const r = size / 2;
  return (
    <g className="press-shape">
      <polygon points={page.map(([x, y]) => `${x},${y}`).join(" ")} vectorEffect="non-scaling-stroke" />
      {!disabled && page.map((p, i) => {
        const q = page[(i + 1) % page.length]!;
        return <circle key={`e${i}`} className="press-shape-edge" role="button" aria-label={`Add a corner after corner ${i + 1}`}
          cx={(p[0] + q[0]) / 2} cy={(p[1] + q[1]) / 2} r={r * 0.6} onPointerDown={(e) => onEdge(e, i)} />;
      })}
      {!disabled && page.map(([x, y], i) => (
        <rect key={`c${i}`} className="press-shape-corner" role="button"
          aria-label={`Corner ${i + 1}${points.length > 3 ? " (Alt-click removes)" : ""}`}
          x={x - r} y={y - r} width={size} height={size} onPointerDown={(e) => onCorner(e, i)} />
      ))}
    </g>
  );
}
