import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GitStatusDto, HistoryDto, StatusDto, TreeDto } from "@smartmet-layer-editor/server/dto";
import { api, events, publishServerEvent, type Connection } from "./api";
import { ConfirmDialog } from "./components/ConfirmDialog";
import { fetchHistory, hasUnsavedEdits, onHistoryChanged, undoRedo } from "./edit/session";
import { HelpProvider } from "./help/Help";
import { DuplicatesView } from "./components/DuplicatesView";
import { PressLocationsView } from "./components/PressLocationsView";
import { PressSymbolsView } from "./components/PressSymbolsView";
import { FileView } from "./components/FileView";
import { GitBanner, GitPanel } from "./components/GitPanel";
import { Home } from "./components/Home";
import { PressBrowse } from "./components/PressBrowse";
import { PressNewProduct } from "./components/PressNewProduct";
import { ProblemsView } from "./components/ProblemsView";
import { RefactorHost } from "./components/RefactorDialog";
import { Search } from "./components/Search";
import { StatusBar } from "./components/StatusBar";
import { ProductView, type Change } from "./components/ProductView";
import { PreviewHost } from "./components/PreviewPanel";
import { Tree } from "./components/Tree";
import { formatRoute, parseRoute, stashedFiles, type Route } from "./route";

/**
 * Whether a navigation leaves the editable view: another file, or a product's Raw/Resolved switch.
 * A line or layer change on the same file keeps the editor and its unsaved text.
 */
function leavesEditor(from: Route, to: Route): boolean {
  const file = (r: Route) => (r.view === "product" || r.view === "file" ? `${r.view}:${r.file}` : r.view);
  if (file(from) !== file(to)) return true;
  return from.view === "product" && to.view === "product" && (from.mode ?? "resolved") !== (to.mode ?? "resolved");
}

function View({ route, tree, status, change, origin, git, onGit }: {
  route: Route; tree?: TreeDto; status?: StatusDto; change: Change; origin?: string; git?: GitStatusDto; onGit: (s: GitStatusDto) => void;
}) {
  if (route.view === "home") return <Home status={status} tree={tree} />;
  if (route.view === "problems") return <ProblemsView change={change} />;
  if (route.view === "git") {
    // A handoff no longer in the page (a reload) ticks nothing rather than everything.
    const files = route.handoff !== undefined ? (stashedFiles(route.handoff) ?? []) : route.files;
    const preset = files || route.title !== undefined ? { ...(files ? { files } : {}), ...(route.title !== undefined ? { title: route.title } : {}) } : undefined;
    return <GitPanel key={formatRoute(route)} git={git} onGit={onGit} {...(preset ? { preset } : {})} />;
  }
  if (route.view === "duplicates") return <DuplicatesView />;
  if (route.view === "press-locations") return <PressLocationsView customer={route.customer} />;
  if (route.view === "press-symbols") return <PressSymbolsView customer={route.customer} />;
  if (route.view === "press-browse") return <PressBrowse tree={tree} {...(route.customer !== undefined ? { customer: route.customer } : {})} />;
  if (route.view === "press-new") return <PressNewProduct tree={tree} {...(route.customer !== undefined ? { customer: route.customer } : {})} />;
  if (route.view === "product") return <div className="view-col"><GitBanner git={git} /><ProductView route={route} change={change} /></div>;
  return <div className="view-col"><GitBanner git={git} /><FileView route={route} change={change} fromProduct={origin} /></div>;
}

export function App() {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  // The product a file view was opened from (offers a private copy of a shared include).
  const [origin, setOrigin] = useState<string>();
  const routeRef = useRef(route);
  const shownHash = useRef(window.location.hash);
  const [leaving, setLeaving] = useState<string>(); // a navigation waiting for "discard unsaved edits?"
  const [history, setHistory] = useState<HistoryDto>();
  const [historyBusy, setHistoryBusy] = useState(false);
  const [historyMessage, setHistoryMessage] = useState<string>();
  const historySeq = useRef(0);
  const [status, setStatus] = useState<StatusDto>();
  const [tree, setTree] = useState<TreeDto>();
  const [git, setGit] = useState<GitStatusDto>();
  // Load errors by source; a later successful load of the same source clears its error.
  const [errors, setErrors] = useState<{ tree?: string; status?: string }>({});
  const error = errors.tree ?? errors.status;
  const [connection, setConnection] = useState<Connection>("open");
  const [change, setChange] = useState<Change>({ seq: 0 });
  const [width, setWidth] = useState(320);
  const dragging = useRef(false);
  const [previewOpen, setPreviewOpen] = useState(true);
  // the file column (search and tree) can be closed to give the views room; remembered in this browser
  const [filesOpen, setFilesOpenState] = useState(() => { try { return localStorage.getItem("slayer.filesOpen") !== "0"; } catch { return true; } });
  const setFilesOpen = (on: boolean) => { setFilesOpenState(on); try { localStorage.setItem("slayer.filesOpen", on ? "1" : "0"); } catch { /* no storage */ } };
  const [previewWidth, setPreviewWidth] = useState(460);
  const previewDragging = useRef(false);
  const [previewHost, setPreviewHost] = useState<HTMLElement | null>(null);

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

  // Git status: the SSE `git` event carries later changes; a failed load leaves the branch unshown.
  const gitSeq = useRef(0);
  const applyGit = useCallback((s: GitStatusDto) => { gitSeq.current++; setGit(s); }, []);
  const loadGit = useCallback(() => {
    const n = ++gitSeq.current;
    api<GitStatusDto>("/api/git/status").then((s) => { if (n === gitSeq.current) setGit(s); }, () => { /* keeps the last known */ });
  }, []);

  const loadHistory = useCallback(() => {
    const n = ++historySeq.current;
    fetchHistory().then((h) => { if (n === historySeq.current) setHistory(h); }, () => { /* buttons stay as they were */ });
  }, []);

  useEffect(() => onHistoryChanged(loadHistory), [loadHistory]);

  const show = useCallback((hash: string) => {
    const next = parseRoute(hash);
    const prev = routeRef.current;
    shownHash.current = hash;
    routeRef.current = next;
    setOrigin((o) => next.view !== "file" ? undefined : prev.view === "product" ? prev.file : prev.view === "file" && prev.file === next.file ? o : undefined);
    setRoute(next);
  }, []);

  // Navigation with unsaved edits asks first: the address is put back until the user decides.
  useEffect(() => {
    const onHash = () => {
      const h = window.location.hash;
      if (h === shownHash.current) return;
      if (hasUnsavedEdits() && leavesEditor(routeRef.current, parseRoute(h))) {
        window.history.replaceState(null, "", window.location.pathname + window.location.search + shownHash.current);
        setLeaving(h);
        return;
      }
      show(h);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [show]);

  const runHistory = (which: "undo" | "redo") => {
    const id = which === "undo" ? history?.undo?.[0]?.id : history?.redo?.[0]?.id;
    setHistoryBusy(true); setHistoryMessage(undefined);
    void undoRedo(which, id).then((r) => {
      setHistoryBusy(false);
      if (!r.ok) { setHistoryMessage(r.message); loadHistory(); } // after success, onHistoryChanged reloads it
    });
  };

  useEffect(() => {
    loadStatus();
    loadTree();
    loadHistory();
    loadGit();
    return events((e) => {
      if (e.type === "index") {
        if (!hasStatus.current) loadStatus();
        else setStatus((s) => s && { ...s, index: { ...s.index, state: e.state, done: e.done, total: e.total, ...(e.builtAt !== undefined ? { builtAt: e.builtAt } : {}) } });
        if (e.state !== "building") { loadTree(); setChange((c) => ({ seq: c.seq + 1 })); }
      } else if (e.type === "smartmet") {
        setStatus((s) => s && { ...s, smartmet: e.status });
      } else if (e.type === "changed") { loadTree(); loadHistory(); setChange((c) => ({ seq: c.seq + 1, files: e.files })); }
      else if (e.type === "git") applyGit(e.status);
      else if (e.type === "history") { setHistoryMessage(e.reason); loadHistory(); }
      publishServerEvent(e); // after App's own handling
    }, (c) => {
      setConnection(c);
      if (c !== "open") wasDown.current = true;
      else if (wasDown.current) { wasDown.current = false; loadStatus(); loadTree(); loadGit(); setChange((c) => ({ seq: c.seq + 1, reconnect: true })); publishServerEvent({ type: "reconnected" }); } // events may have been missed
    });
  }, [loadTree, loadStatus, loadHistory, loadGit, applyGit]);

  const startDrag = (e: React.PointerEvent) => {
    dragging.current = true;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onDrag = (e: React.PointerEvent) => { if (dragging.current) setWidth(Math.max(160, Math.min(e.clientX, window.innerWidth - 200))); };
  const startPreviewDrag = (e: React.PointerEvent) => {
    previewDragging.current = true;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onPreviewDrag = (e: React.PointerEvent) => {
    if (previewDragging.current) setPreviewWidth(Math.max(200, Math.min(window.innerWidth - e.clientX, window.innerWidth - width - 200)));
  };
  const slot = useMemo(() => ({ host: previewHost, visible: previewOpen, ...(status?.smartmet ? { server: status.smartmet } : {}) }), [previewHost, previewOpen, status?.smartmet]);
  const left = filesOpen ? `${width}px 5px` : "28px";
  const columns = previewOpen ? `${left} 1fr 5px ${previewWidth}px` : `${left} 1fr 28px`;

  return (
    <HelpProvider>
    <RefactorHost>
    <div className="app">
      <div className="panes" style={{ gridTemplateColumns: columns }}>
        {/* Stays mounted when closed: the search text and the open folders are kept. */}
        <nav className={filesOpen ? "left" : "left collapsed"} aria-label="Files">
          {filesOpen ? (
            <div className="left-head">
              <span>Files</span>
              <button className="pane-toggle" title="Hide the files" aria-label="Hide the files" onClick={() => setFilesOpen(false)}>«</button>
            </div>
          ) : <button className="pane-toggle" title="Show the files" aria-label="Show the files" onClick={() => setFilesOpen(true)}>»</button>}
          <div hidden={!filesOpen}>
            <Search index={status?.index} />
            {tree && <Tree tree={tree} route={route} />}
          </div>
        </nav>
        {filesOpen && <div className="splitter" role="separator" onPointerDown={startDrag} onPointerMove={onDrag}
          onPointerUp={() => { dragging.current = false; }} />}
        <main className="centre">
          <PreviewHost.Provider value={slot}>
            {error ? <p className="error" role="alert">{error}</p> : <View route={route} tree={tree} status={status} change={change} origin={origin} git={git} onGit={applyGit} />}
          </PreviewHost.Provider>
        </main>
        {previewOpen && <div className="splitter" role="separator" onPointerDown={startPreviewDrag} onPointerMove={onPreviewDrag}
          onPointerUp={() => { previewDragging.current = false; }} />}
        {/* The column stays mounted when collapsed: the panel keeps its before image and pauses. */}
        <aside className={previewOpen ? "right" : "right collapsed"} aria-label="Preview">
          {previewOpen ? (
            <div className="right-head">
              <span>Preview</span>
              <button title="Hide the preview" aria-label="Hide the preview" onClick={() => setPreviewOpen(false)}>»</button>
            </div>
          ) : <button title="Show the preview" aria-label="Show the preview" onClick={() => setPreviewOpen(true)}>«</button>}
          <div className="preview-host" ref={setPreviewHost} hidden={!previewOpen} />
        </aside>
      </div>
      <StatusBar status={status} connection={connection} git={git}
        undo={{ history, busy: historyBusy, message: historyMessage, onUndo: () => runHistory("undo"), onRedo: () => runHistory("redo") }} />
      {leaving !== undefined && (
        <ConfirmDialog title="Unsaved edits" confirm="Discard and leave" cancel="Stay"
          onConfirm={() => { const h = leaving; setLeaving(undefined); show(h); window.location.hash = h; }}
          onCancel={() => setLeaving(undefined)}>
          This view has edits that are not saved. Leaving discards them.
        </ConfirmDialog>
      )}
    </div>
    </RefactorHost>
    </HelpProvider>
  );
}
