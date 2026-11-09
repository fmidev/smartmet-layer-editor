import type { ReactNode } from "react";
import type { OutlineDto } from "@smartmet-layer-editor/server/dto";
import { formatRoute } from "../route";

/** A click that should open the link elsewhere (new tab or window), not be handled in place. */
const elsewhere = (e: React.MouseEvent) => e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;

export interface Position { index: number; count: number }
interface OutlineProps {
  nodes: OutlineDto[];
  onPick: (n: OutlineDto) => void;
  /** The product's own file: nodes from other files show where they are defined instead of `actions`. */
  productFile?: string;
  actions?: (n: OutlineDto, pos: Position) => ReactNode;
}

export function Outline({ nodes, onPick, productFile, actions }: OutlineProps) {
  if (nodes.length === 0) return null;
  return <ul className="outline">{nodes.map((n, i) => <OutlineNode key={i} node={n} pos={{ index: i, count: nodes.length }} onPick={onPick} productFile={productFile} actions={actions} />)}</ul>;
}

function OutlineNode({ node, pos, onPick, productFile, actions }: Omit<OutlineProps, "nodes"> & { node: OutlineDto; pos: Position }) {
  const marker = node.source.via === "include" ? "inc" : node.source.via === "ref" ? "ref" : undefined;
  const foreign = productFile !== undefined && node.source.file !== productFile;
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
        {foreign
          ? <span className="odef note">Defined in <a href={to}>{node.source.file}</a></span>
          : actions?.(node, pos)}
      </div>
      <Outline nodes={node.children} onPick={onPick} productFile={productFile} actions={actions} />
    </li>
  );
}
