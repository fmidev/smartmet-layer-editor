import type { ReactNode } from "react";
import type { OutlineDto } from "@smartmet-layer-editor/server/dto";
import { formatRoute } from "../route";

/** A click that should open the link elsewhere (new tab or window), not be handled in place. */
const elsewhere = (e: React.MouseEvent) => e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;

export interface Position { index: number; count: number }
interface OutlineProps {
  nodes: OutlineDto[];
  onPick: (n: OutlineDto) => void;
  /** The product's own file: nodes that are not written in it at their path show why instead of `actions`. */
  productFile?: string;
  /** Name of the variant the outline belongs to (for "Set by variant"). */
  variant?: string;
  actions?: (n: OutlineDto, pos: Position) => ReactNode;
  /** Shown for every node (e.g. the colour scale button), wherever it is written. */
  extra?: (n: OutlineDto) => ReactNode;
}

export function Outline({ nodes, onPick, productFile, variant, actions, extra }: OutlineProps) {
  if (nodes.length === 0) return null;
  return <ul className="outline">{nodes.map((n, i) => <OutlineNode key={i} node={n} pos={{ index: i, count: nodes.length }} onPick={onPick} productFile={productFile} variant={variant} actions={actions} extra={extra} />)}</ul>;
}

function OutlineNode({ node, pos, onPick, productFile, variant, actions, extra }: Omit<OutlineProps, "nodes"> & { node: OutlineDto; pos: Position }) {
  const marker = node.source.via === "include" ? "inc" : node.source.via === "ref" ? "ref" : undefined;
  const foreign = productFile !== undefined && !node.inFile;
  const to = formatRoute({ view: "file", file: node.source.file, ...(node.source.line === undefined ? {} : { line: node.source.line }) });
  return (
    <li>
      <div className="outline-line">
        <a className="outline-row" href={to}
          onClick={(e) => { if (elsewhere(e)) return; e.preventDefault(); onPick(node); }}
          title={`${node.source.file}${node.source.line ? `:${node.source.line}` : ""}`}>
          <span className="otype">{node.layerType ?? node.tag ?? node.kind}</span>
          {node.qid && <span className="oqid">{node.qid}</span>}
          {node.parameter && <span className="oparam">{node.parameter}</span>}
          {marker && <span className={`omark ${marker}`}>{marker}</span>}
        </a>
        {!foreign ? actions?.(node, pos)
          : node.source.file !== productFile ? <span className="odef note">Defined in <a href={to}>{node.source.file}</a></span>
          : node.source.via === "substitution" ? <span className="odef note">Set by variant{variant ? ` ${variant}` : ""}</span>
          : <span className="odef note">Copied by ref:</span>}
        {extra?.(node)}
      </div>
      <Outline nodes={node.children} onPick={onPick} productFile={productFile} variant={variant} actions={actions} extra={extra} />
    </li>
  );
}
