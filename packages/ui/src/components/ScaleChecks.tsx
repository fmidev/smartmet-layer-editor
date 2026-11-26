// Checks and helpers of a colour scale (editor suggestions, part C): densify, readability (CIEDE2000 between
// neighbours, colour-blind simulation, lightness order), the temperature convention (an edge at 0 °C, 5 °C
// bands), colours missing from the press product's CMYK palette, and the scales commonly used with the
// parameter. Each finding states its basis; edits go through the scale operations as usual.

import { useState } from "react";
import { classConventions, parameterClass, scaleReadability, SUGGESTION_THRESHOLDS } from "@smartmet-layer-editor/core";
import type { ScaleDto, ScaleOp, ScaleTarget, ScaleUsageDto } from "@smartmet-layer-editor/server/dto";
import { api } from "../api";
import { customerFilePath, useCustomerFile } from "../press/customerFile";

type Op = (o: ScaleOp, args: Record<string, unknown>, label: string, files?: string[]) => void;

const Basis = ({ b, title }: { b: string; title?: string }) => <span className="suggest-basis" title={title}>{b}</span>;

function PaletteCheck({ dto, colours }: { dto: ScaleDto; colours: string[] }) {
  const where = dto.product && dto.pressPalette ? customerFilePath(dto.product, dto.pressPalette, "palette") : undefined;
  const { file } = useCustomerFile(typeof where === "string" ? where : undefined, () => {});
  if (typeof where !== "string") return null;
  if (file.state !== "ok" && file.state !== "missing") return null;
  const known = new Set(Object.keys(file.state === "ok" ? file.doc : {}).map((k) => k.toLowerCase()));
  const missing = [...new Set(colours)].filter((c) => !known.has(c));
  if (missing.length === 0) return <li><Basis b="convention" /> Every colour of the scale is in the CMYK palette {dto.pressPalette}.</li>;
  return (
    <li><Basis b="convention" /> {missing.length} colour{missing.length > 1 ? "s are" : " is"} not in the CMYK palette {dto.pressPalette}, so the server converts {missing.length > 1 ? "them" : "it"} without exact inks:{" "}
      {missing.map((c) => <span key={c} className="swatch" title={c} style={{ background: c }} />)}{" "}
      <span className="note">Add them in the product's Press settings (palette). The gamut of the ICC profile is not checked in the editor.</span></li>
  );
}

export function ScaleChecks({ dto, sel, locked, op, structural, colourFiles, usageTarget }: {
  dto: ScaleDto; sel: number | undefined; locked: boolean; op: Op; structural: string[]; colourFiles: string[]; usageTarget?: ScaleTarget;
}) {
  const [parts, setParts] = useState(2);
  const [usage, setUsage] = useState<ScaleUsageDto | "loading" | string>();
  const iso = dto.kind === "isoband";
  const colours = dto.bands.map((b) => (iso ? b.fill?.hex : b.stroke?.hex)).map((c) => c?.toLowerCase());
  const findings = scaleReadability(colours, SUGGESTION_THRESHOLDS.colourDifference);
  const pc = parameterClass(dto.parameter);
  const conv = pc ? classConventions(pc) : {};

  // the temperature convention: an edge at 0 and bands of the usual width
  const convention: { text: string; shift?: number }[] = [];
  if (iso && conv.edgeAt !== undefined) {
    const edges = [...new Set(dto.bands.flatMap((b) => [b.lo, b.hi]).filter((x): x is number => x !== undefined))].sort((a, b) => a - b);
    const crosses = edges.length > 0 && edges[0]! < conv.edgeAt && edges[edges.length - 1]! > conv.edgeAt;
    if (crosses && !edges.includes(conv.edgeAt)) {
      const near = edges.reduce((a, b) => (Math.abs(b - conv.edgeAt!) < Math.abs(a - conv.edgeAt!) ? b : a));
      convention.push({ text: `No band edge at ${conv.edgeAt} °C (the nearest is ${near})`, shift: conv.edgeAt - near });
    }
    const widths = [...new Set(dto.bands.filter((b) => b.lo !== undefined && b.hi !== undefined).map((b) => b.hi! - b.lo!))];
    if (conv.bandWidth !== undefined && widths.length > 0 && !widths.every((w) => w === conv.bandWidth))
      convention.push({ text: `Bands are ${widths.slice(0, 4).join(", ")}${widths.length > 4 ? ", …" : ""} °C wide; ${conv.bandWidth} °C bands are the usual ones${widths.every((w) => w > conv.bandWidth! && w % conv.bandWidth! === 0) ? " (Densify can split them)" : ""}` });
  }

  const loadUsage = () => {
    if (!usageTarget || !("layer" in usageTarget)) return;
    setUsage("loading");
    api<ScaleUsageDto>("/api/scale/usage", { product: usageTarget.product, layer: JSON.stringify(usageTarget.layer), ...(usageTarget.variant !== undefined ? { variant: String(usageTarget.variant) } : {}) })
      .then(setUsage, (e: unknown) => setUsage(e instanceof Error ? e.message : String(e)));
  };

  return (
    <details className="scale-checks" open={findings.length + convention.length > 0}>
      <summary>Checks and suggestions{findings.length + convention.length > 0 ? ` (${findings.length + convention.length})` : ""}</summary>
      {iso && (
        <div className="scale-toolbar" role="group" aria-label="Densify">
          <label>Densify into <select aria-label="Parts" value={parts} onChange={(e) => setParts(Number(e.target.value))}>
            {[2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}</select> parts:</label>
          <button disabled={locked || sel === undefined} title={sel === undefined ? "Select a band first" : undefined}
            onClick={() => op("densify", { parts, from: sel, to: sel! + 1 }, `Densify band ${sel! + 1} into ${parts}`, structural)}>the selected band</button>
          <button disabled={locked} onClick={() => op("densify", { parts }, `Densify every band into ${parts}`, structural)}>every band</button>
          <span className="note">limits evenly spaced, colours towards the next band, names by the scale's pattern</span>
        </div>
      )}
      <ul className="scale-findings">
        {findings.map((f, i) => <li key={i}><Basis b={f.kind === "lightness" ? "heuristic" : "computed"} /> {f.text}</li>)}
        {convention.map((c, i) => (
          <li key={`c${i}`}><Basis b="convention" title={conv.evidence} /> {c.text}
            {c.shift !== undefined && <> <button disabled={locked} onClick={() => op("shift", { delta: c.shift }, `Shift the limits by ${c.shift}`, structural)}>Shift the limits by {c.shift}</button></>}</li>
        ))}
        {findings.length === 0 && convention.length === 0 && <li className="note">The neighbouring colours are distinct (also with deuteranopia and protanopia).</li>}
        {dto.pressPalette && <PaletteCheck dto={dto} colours={colours.filter((c): c is string => c !== undefined)} />}
      </ul>
      {dto.parameter && usageTarget && "layer" in usageTarget && (
        <div className="scale-usage">
          <button onClick={loadUsage} disabled={usage === "loading"}>Commonly used with {dto.parameter}…</button>
          {typeof usage === "string" && usage !== "loading" && <p className="error">{usage}</p>}
          {typeof usage === "object" && (usage.scales.length === 0 ? <p className="note">No other scale for {dto.parameter} in this customer's products.</p> : (
            <table className="bands"><thead><tr><th>scale</th><th>products</th><th /></tr></thead>
              <tbody>{usage.scales.map((u) => (
                <tr key={u.label}>
                  <td>{u.label}{u.current && <span className="note"> (this one)</span>}</td>
                  <td title={u.products.join(", ")}>{u.count}</td>
                  <td>{!u.current && <button disabled={locked} onClick={() => op("copyPalette", { source: u.source }, `Copy the colours of ${u.label}`, colourFiles)}>Copy its colours</button>}</td>
                </tr>
              ))}</tbody></table>
          ))}
          <span className="note"><Basis b="convention" /> ranked by the number of products</span>
        </div>
      )}
    </details>
  );
}
