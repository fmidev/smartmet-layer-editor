import { useEffect, useMemo, useRef, useState } from "react";
import type { ProductEntry, TreeDto } from "@smartmet-layer-editor/server/dto";
import { formatRoute, type Route } from "../route";

interface Node {
  key: string;
  label: string;
  kind: "folder" | "product" | "file" | "action";
  /** an action row: its link */
  href?: string;
  file?: string;
  entry?: ProductEntry;
  children?: Node[];
}

const base = (f: string) => f.slice(f.lastIndexOf("/") + 1);

function productNodes(key: string, products: ProductEntry[]): Node[] {
  const top: Node[] = [];
  const dirs = new Map<string, Node>();
  for (const p of products) {
    const parts = p.name.split("/");
    let list = top;
    let k = key;
    for (const part of parts.slice(0, -1)) {
      k += `/${part}`;
      let d = dirs.get(k);
      if (!d) { d = { key: k, label: part, kind: "folder", children: [] }; dirs.set(k, d); list.push(d); }
      list = d.children!;
    }
    list.push({ key: `${key}/${p.file}`, label: parts[parts.length - 1], kind: "product", file: p.file, entry: p });
  }
  return top;
}

function fileNodes(key: string, files: string[]): Node[] {
  return files.map((f) => ({ key: `${key}/${f}`, label: base(f), kind: "file", file: f }));
}

export function buildNodes(tree: TreeDto): Node[] {
  // The definition files of gridded producers, a top-level directory beside the roots
  const gridding: Node[] = tree.gridding?.length
    ? [{ key: "gridding", label: "gridding", kind: "folder", children: fileNodes("gridding", tree.gridding) }]
    : [];
  return [...gridding, ...tree.roots.map((r): Node => ({
    key: r.root, label: r.root, kind: "folder",
    children: [
      ...r.customers.map((c): Node => {
        const ck = `${r.root}/c/${c.name}`;
        return { key: ck, label: c.name, kind: "folder", children: [
          { key: `${ck}/products`, label: "products", kind: "folder", children: [
            ...productNodes(`${ck}/products`, c.products),
            ...(r.root === "dali" ? [{ key: `${ck}/products/+new`, label: "+ New press product", kind: "action" as const, href: formatRoute({ view: "press-new", customer: c.name }) }] : []),
          ] },
          { key: `${ck}/layers`, label: "layers", kind: "folder", children: fileNodes(`${ck}/layers`, c.layerFiles) },
        ] };
      }),
      { key: `${r.root}/resources`, label: "resources", kind: "folder", children: fileNodes(`${r.root}/resources`, r.resources) },
    ],
  }))];
}

/** Keys of the folders above the node showing `file`. */
function ancestors(nodes: Node[], file: string, trail: string[] = []): string[] | undefined {
  for (const n of nodes) {
    if (n.file === file) return trail;
    if (n.children) {
      const found = ancestors(n.children, file, [...trail, n.key]);
      if (found) return found;
    }
  }
  return undefined;
}

function Badge({ n, kind }: { n?: number; kind: "errors" | "warnings" }) {
  return n ? <span className={`badge ${kind}`} aria-label={`${n} ${kind}`}>{n}</span> : null;
}

export function Tree({ tree, route }: { tree: TreeDto; route: Route }) {
  const nodes = useMemo(() => buildNodes(tree), [tree]);
  const [open, setOpen] = useState<Set<string>>(() => new Set(nodes.map((n) => n.key)));
  const current = route.view === "product" || route.view === "file" ? route.file : undefined;

  // Expands to the current item when the route changes, not on every tree refresh.
  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  useEffect(() => {
    if (!current) return;
    const keys = ancestors(nodesRef.current, current);
    if (keys) setOpen((o) => (keys.every((k) => o.has(k)) ? o : new Set([...o, ...keys])));
  }, [current]);

  const toggle = (key: string) => setOpen((o) => { const s = new Set(o); if (!s.delete(key)) s.add(key); return s; });

  const render = (n: Node, depth: number) => {
    const pad = { paddingLeft: 6 + depth * 14 };
    if (n.kind === "folder") {
      const expanded = open.has(n.key);
      return (
        <li key={n.key} role="none">
          <div role="treeitem" aria-expanded={expanded} className="row folder" style={pad} tabIndex={0}
            onClick={() => toggle(n.key)}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(n.key); } }}>
            <span className="twisty">{expanded ? "▾" : "▸"}</span><span className="label">{n.label}</span>
          </div>
          {expanded && <ul role="group">{n.children!.map((c) => render(c, depth + 1))}</ul>}
        </li>
      );
    }
    if (n.kind === "action") return <li key={n.key} role="none"><a role="treeitem" className="row leaf action" style={pad} href={n.href}><span className="label">{n.label}</span></a></li>;
    const selected = n.file === current;
    const href = formatRoute(n.kind === "product" ? { view: "product", file: n.file! } : { view: "file", file: n.file! });
    // A real link: plain click and Enter navigate; middle-click, new tab and copy link work too.
    return (
      <li key={n.key} role="none">
        <a role="treeitem" aria-selected={selected} className={`row leaf${selected ? " current" : ""}`} style={pad}
          title={n.file} href={href}>
          <span className="label">{n.label}</span>
          {n.entry && <><Badge n={n.entry.errors} kind="errors" /><Badge n={n.entry.warnings} kind="warnings" /></>}
        </a>
      </li>
    );
  };

  return <ul role="tree" className="tree">{nodes.map((n) => render(n, 0))}</ul>;
}
