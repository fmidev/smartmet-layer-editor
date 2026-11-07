import { useCallback, useEffect, useRef, useState } from "react";
import type { StatusDto, TreeDto } from "@tessera/server/dto";
import { api, events, type Connection } from "./api";
import { Search } from "./components/Search";
import { StatusBar } from "./components/StatusBar";
import { Tree } from "./components/Tree";
import { parseRoute, type Route } from "./route";

// Placeholders: Tasks 10-11 replace these with the real views.
function View({ route, tree }: { route: Route; tree?: TreeDto }) {
  if (route.view === "home") {
    const roots = tree?.roots ?? [];
    const products = roots.reduce((n, r) => n + r.customers.reduce((m, c) => m + c.products.length, 0), 0);
    return <p>{roots.length} roots, {products} products. Pick one on the left.</p>;
  }
  if (route.view === "problems") return <p>Problems</p>;
  return <p>{route.view === "product" ? "Product" : "File"}: {route.file}</p>;
}

export function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  const [status, setStatus] = useState<StatusDto>();
  const [tree, setTree] = useState<TreeDto>();
  const [error, setError] = useState<string>();
  const [connection, setConnection] = useState<Connection>("open");
  const [width, setWidth] = useState(320);
  const dragging = useRef(false);

  const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
  const treeSeq = useRef(0);
  const statusSeq = useRef(0);
  const hasStatus = useRef(false);
  const wasDown = useRef(false);

  // Only the latest request may apply its result.
  const loadTree = useCallback(() => {
    const n = ++treeSeq.current;
    api<TreeDto>("/api/tree").then((t) => { if (n === treeSeq.current) setTree(t); }, fail);
  }, []);
  const loadStatus = useCallback(() => {
    const n = ++statusSeq.current;
    api<StatusDto>("/api/status").then((s) => { if (n === statusSeq.current) { hasStatus.current = true; setStatus(s); } }, fail);
  }, []);

  useEffect(() => {
    const onHash = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  useEffect(() => {
    loadStatus();
    loadTree();
    return events((e) => {
      if (e.type === "index") {
        if (!hasStatus.current) loadStatus();
        else setStatus((s) => s && { ...s, index: { ...s.index, state: e.state, done: e.done, total: e.total } });
        if (e.state === "ready") loadTree();
      } else loadTree();
    }, (c) => {
      setConnection(c);
      if (c !== "open") wasDown.current = true;
      else if (wasDown.current) { wasDown.current = false; loadStatus(); loadTree(); } // events may have been missed
    });
  }, [loadTree, loadStatus]);

  const startDrag = (e: React.PointerEvent) => {
    dragging.current = true;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onDrag = (e: React.PointerEvent) => { if (dragging.current) setWidth(Math.max(160, Math.min(e.clientX, window.innerWidth - 200))); };

  return (
    <div className="app">
      <div className="panes" style={{ gridTemplateColumns: `${width}px 5px 1fr` }}>
        <nav className="left">
          <Search index={status?.index} />
          {tree && <Tree tree={tree} route={route} />}
        </nav>
        <div className="splitter" role="separator" onPointerDown={startDrag} onPointerMove={onDrag}
          onPointerUp={() => { dragging.current = false; }} />
        <main className="centre">
          {error ? <p className="error" role="alert">{error}</p> : <View route={route} tree={tree} />}
        </main>
      </div>
      <StatusBar status={status} connection={connection} />
    </div>
  );
}
