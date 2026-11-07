import type { OutlineDto } from "@tessera/server/dto";

export function Outline({ nodes, onPick }: { nodes: OutlineDto[]; onPick: (n: OutlineDto) => void }) {
  if (nodes.length === 0) return null;
  return <ul className="outline">{nodes.map((n, i) => <OutlineNode key={i} node={n} onPick={onPick} />)}</ul>;
}

function OutlineNode({ node, onPick }: { node: OutlineDto; onPick: (n: OutlineDto) => void }) {
  const marker = node.source.via === "include" ? "inc" : node.source.via === "ref" ? "ref" : undefined;
  return (
    <li>
      <div className="outline-row" onClick={() => onPick(node)}
        title={`${node.source.file}${node.source.line ? `:${node.source.line}` : ""}`}>
        <span className="otype">{node.layerType ?? node.tag ?? node.kind}</span>
        {node.qid && <span className="oqid">{node.qid}</span>}
        {node.parameter && <span className="oparam">{node.parameter}</span>}
        {marker && <span className={`omark ${marker}`}>{marker}</span>}
      </div>
      <Outline nodes={node.children} onPick={onPick} />
    </li>
  );
}
