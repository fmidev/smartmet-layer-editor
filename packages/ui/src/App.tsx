import { useCallback, useEffect, useRef, useState } from "react";
import type { StatusDto, TreeDto } from "@smartmet-layer-editor/server/dto";
import { api, events, type Connection } from "./api";
import { FileView } from "./components/FileView";
import { Home } from "./components/Home";
import { ProblemsView } from "./components/ProblemsView";
import { Search } from "./components/Search";
import { StatusBar } from "./components/StatusBar";
import { ProductView, type Change } from "./components/ProductView";
import { Tree } from "./components/Tree";
import { parseRoute, type Route } from "./route";

function View({ route, tree, status, change }: { route: Route; tree?: TreeDto; status?: StatusDto; change: Change }) {
  if (route.view === "home") return <Home status={status} tree={tree} />;
  if (route.view === "problems") return <ProblemsView change={change} />;
  if (route.view === "product") return <ProductView route={route} change={change} />;
  return <FileView route={route} change={change} />;
}

export function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  const [status, setStatus] = useState<StatusDto>();
  const [tree, setTree] = useState<TreeDto>();
  // Load errors by source; a later successful load of the same source clears its error.
  const [errors, setErrors] = useState<{ tree?: string; status?: string }>({});
  const error = errors.tree ?? errors.status;
  const [connection, setConnection] = useState<Connection>("open");
  const [change, setChange] = useState<Change>({ seq: 0 });
  const [width, setWidth] = useState(320);
  const dragging = useRef(false);

  const fail = (key: "tree" | "status") => (e: unknown) => setErrors((x) => ({ ...x, [key]: e instanceof Error ? e.message : String(e) }));
  const ok = (key: "tree" | "status") => setErrors((x) => (x[key] === undefined ? x : { ...x, [key]: undefined }));
  const treeSeq = useRef(0);
  const statusSeq = useRef(0);
  const hasStatus = useRef(false);
  const wasDown = useRef(false);

  // Only the latest request may apply its result.
  const loadTree = useCallback(() => {
    const n = ++treeSeq.current;
    api<TreeDto>("/api/tree").then((t) => { if (n === treeSeq.current) { ok("tree"); setTree(t); } },
      (e: unknown) => { if (n === treeSeq.current) fail("tree")(e); });
  }, []);
  const loadStatus = useCallback(() => {
    const n = ++statusSeq.current;
    api<StatusDto>("/api/status").then((s) => { if (n === statusSeq.current) { ok("status"); hasStatus.current = true; setStatus(s); } },
      (e: unknown) => { if (n === statusSeq.current) fail("status")(e); });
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
        else setStatus((s) => s && { ...s, index: { ...s.index, state: e.state, done: e.done, total: e.total, ...(e.builtAt !== undefined ? { builtAt: e.builtAt } : {}) } });
        if (e.state !== "building") { loadTree(); setChange((c) => ({ seq: c.seq + 1 })); }
      } else { loadTree(); setChange((c) => ({ seq: c.seq + 1, files: e.files })); }
    }, (c) => {
      setConnection(c);
      if (c !== "open") wasDown.current = true;
      else if (wasDown.current) { wasDown.current = false; loadStatus(); loadTree(); setChange((c) => ({ seq: c.seq + 1 })); } // events may have been missed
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
          {error ? <p className="error" role="alert">{error}</p> : <View route={route} tree={tree} status={status} change={change} />}
        </main>
      </div>
      <StatusBar status={status} connection={connection} />
    </div>
  );
}
