import type { ColourDto, ScaleBandDto, ScaleDto } from "@smartmet-layer-editor/server/dto";

const H = 320;
const W = 28;

/** A colour as a paint value and opacity; undefined for none / unknown. */
export function paint(c: ColourDto | undefined): { fill: string; opacity: number } | undefined {
  if (!c) return undefined;
  if (c.kind === "rgba" && c.hex) return { fill: c.hex, opacity: c.alpha ?? 1 };
  return undefined;
}

const fmt = (x: number) => String(Number(x.toPrecision(6)));

/**
 * Each band's extent on the bar's axis: isobands lo…hi (an open end gets the width of the nearest
 * closed band), isolines their value. Bands without limits are left out.
 */
export function extents(scale: Pick<ScaleDto, "kind" | "bands">): { band: number; lo: number; hi: number }[] {
  const iso = scale.kind === "isoband";
  const items = scale.bands.map((b, band) => ({ band, lo: iso ? b.lo : b.value, hi: iso ? b.hi : b.value }))
    .filter((e) => e.lo !== undefined || e.hi !== undefined)
    .sort((a, b) => (a.lo ?? -Infinity) - (b.lo ?? -Infinity) || (a.hi ?? Infinity) - (b.hi ?? Infinity));
  const closed = items.filter((e) => e.lo !== undefined && e.hi !== undefined && e.hi > e.lo);
  const width = (k: number) => {
    let best: (typeof closed)[number] | undefined;
    for (const c of closed) if (!best || Math.abs(items.indexOf(c) - k) < Math.abs(items.indexOf(best) - k)) best = c;
    return best ? best.hi! - best.lo! : 1;
  };
  return items.map((e, k) => {
    const lo = e.lo ?? e.hi! - width(k);
    const hi = e.hi ?? e.lo! + width(k);
    return { band: e.band, lo, hi };
  });
}

/** A to-scale vertical bar of the scale's colours: high values on top. */
export function ColourBar({ scale, selected, onPick }: { scale: Pick<ScaleDto, "kind" | "bands">; selected?: number; onPick?: (band: number) => void }) {
  const ex = extents(scale);
  if (ex.length === 0) return <div className="colour-bar note" data-testid="colour-bar">No bands</div>;
  const min = Math.min(...ex.map((e) => e.lo));
  const max = Math.max(...ex.map((e) => e.hi));
  const span = max > min ? max - min : 1;
  const y = (v: number) => H - ((v - min) / span) * H;
  const iso = scale.kind === "isoband";
  const label = (b: ScaleBandDto) => iso ? `${b.lo === undefined ? "-inf" : fmt(b.lo)} … ${b.hi === undefined ? "inf" : fmt(b.hi)}` : fmt(b.value ?? 0);
  // Ticks at the limits as written (an open end's drawn extent is not a value).
  const real = (b: ScaleBandDto) => (iso ? [b.lo, b.hi] : [b.value]).filter((v): v is number => v !== undefined);
  const ticks = [...new Set(ex.flatMap((e) => real(scale.bands[e.band])))].sort((a, b) => a - b);
  return (
    <svg className="colour-bar" data-testid="colour-bar" width={W + 60} height={H + 12} viewBox={`0 -6 ${W + 60} ${H + 12}`} role="img" aria-label="Colour bar">
      <rect x={0} y={0} width={W} height={H} className="colour-bar-bg" />
      {ex.map((e) => {
        const b = scale.bands[e.band];
        const p = paint(iso ? b.fill : b.stroke);
        const title = `${b.qid ?? `band ${e.band + 1}`}: ${label(b)}`;
        const onClick = onPick ? () => onPick(e.band) : undefined;
        if (!iso) {
          return (
            <line key={e.band} x1={0} x2={W} y1={y(e.lo)} y2={y(e.lo)} stroke={p?.fill ?? "currentColor"} strokeOpacity={p?.opacity ?? 1}
              strokeWidth={selected === e.band ? 4 : 2} onClick={onClick} aria-label={title}><title>{title}</title></line>
          );
        }
        const top = y(e.hi), h = Math.max(1, y(e.lo) - top);
        return (
          <rect key={e.band} x={0} y={top} width={W} height={h} fill={p?.fill ?? "none"} fillOpacity={p?.opacity ?? 1}
            className={selected === e.band ? "selected" : undefined} onClick={onClick} aria-label={title}><title>{title}</title></rect>
        );
      })}
      {ticks.length <= 40 && ticks.map((t) => <text key={t} x={W + 4} y={y(t) + 4} className="colour-bar-tick">{fmt(t)}</text>)}
    </svg>
  );
}
