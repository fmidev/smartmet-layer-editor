import type { OutlineDto } from "@smartmet-layer-editor/server/dto";
import { formatRoute } from "../route";

/** A click that should open the link elsewhere (new tab or window), not be handled in place. */
const elsewhere = (e: React.MouseEvent) => e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;

export function Outline({ nodes, onPick }: { nodes: OutlineDto[]; onPick: (n: OutlineDto) => void }) {
  if (nodes.length === 0) return null;
  return <ul className="outline">{nodes.map((n, i) => <OutlineNode key={i} node={n} onPick={onPick} />)}</ul>;
}

function OutlineNode({ node, onPick }: { node: OutlineDto; onPick: (n: OutlineDto) => void }) {
  const marker = node.source.via === "include" ? "inc" : node.source.via === "ref" ? "ref" : undefined;
  return (
    <li>
      <a className="outline-row" href={formatRoute({ view: "file", file: node.source.file, ...(node.source.line === undefined ? {} : { line: node.source.line }) })}
        onClick={(e) => { if (elsewhere(e)) return; e.preventDefault(); onPick(node); }}
        title={`${node.source.file}${node.source.line ? `:${node.source.line}` : ""}`}>
        <span className="otype">{node.layerType ?? node.tag ?? node.kind}</span>
        {node.qid && <span className="oqid">{node.qid}</span>}
        {node.parameter && <span className="oparam">{node.parameter}</span>}
        {marker && <span className={`omark ${marker}`}>{marker}</span>}
      </a>
      <Outline nodes={node.children} onPick={onPick} />
    </li>
  );
}
