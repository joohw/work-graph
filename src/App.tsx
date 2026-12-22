import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type MouseEvent as ReactMouseEvent } from 'react';
import {
  Background,
  Controls,
  Position,
  ReactFlow,
  ReactFlowProvider,
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  useReactFlow,
  type Connection,
  type EdgeChange,
  type Node,
  type NodeChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { ClusterDialog } from './ClusterDialog';
import { CodeDialog } from './calc/CodeDialog';
import { ContextMenu, type MenuItem } from './ContextMenu';
import { HoldTracker } from './HoldTracker';
import type { HoldLatest } from './useHoldToReplace';
import { NOTE } from './NoteNode';
import { CALC_DELAY, CALC_EXEC, CALC_TEST_INPUT, NODE_KINDS, canConnect, isOccupiedSingle, kindOf, nextInputHandle, replaceInput, resetNumbers, testBindingEdges, testEntries, type CalcValue, type ExecData, type RunResult } from './calc/calc';
import { runGraph, testGraph } from './calc/api';
import { CalcContext } from './calc/context';
import {
  BOUNDARY_IN,
  BOUNDARY_OUT,
  createCluster,
  deleteCluster,
  dissolveCluster,
  type ClusterData,
} from './graph/cluster';
import {
  downloadDocument,
  initialDocument,
  parseDocument,
  readDocument,
  useSharedDocument,
  type GraphDocument,
} from './graph/store';
import { EXAMPLES } from './examples';
import { loadViewport, saveViewport } from './graph/viewport';
import { PixelIcon } from './calc/PixelIcon';
import { copyNodes, pasteClipboard, type Clipboard } from './graph/clipboard';
import { nodeTypes } from './nodeTypes';
import { ProjectDialog } from './project/ProjectDialog';
import { MAIN_GRAPH, useProject } from './project/useProject';
import { ProjectContext } from './project/context';
import { GRAPH_REF } from './graphRef';

// A palette entry is a node type: calculator kinds come from NODE_KINDS, the rest are listed below.
type PaletteKind = string;

// Play runs the graph from its own sources; test feeds its test inputs to its 入口 nodes.
type RunMode = 'play' | 'test';

// Minimum time the running state stays visible before a one-shot result is shown.
const RUN_FEEDBACK_MS = 450;
const NO_IDS: ReadonlySet<string> = new Set<string>();

function without(ids: ReadonlySet<string>, id: string): ReadonlySet<string> {
  if (!ids.has(id)) return ids;
  const next = new Set(ids);
  next.delete(id);
  return next;
}

// Data a new node starts with. Calculator kinds come from their NODE_KINDS entry.
const placedData: Record<string, Record<string, unknown>> = {
  [NOTE]: { text: '' },
  [GRAPH_REF]: { path: '' },
  [BOUNDARY_IN]: { label: '入口' },
  [BOUNDARY_OUT]: { label: '出口' },
};

function defaultDataOf(kind: PaletteKind): Record<string, unknown> {
  return kindOf(kind)?.defaultData ?? placedData[kind] ?? {};
}

interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

interface PointerLike {
  preventDefault: () => void;
  clientX: number;
  clientY: number;
}

// Typing in a field keeps its own copy and paste.
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

function Editor() {
  const [doc, setDoc] = useSharedDocument(initialDocument);
  // The saved view is restored on start; without one, the canvas fits the graph.
  const [initialViewport] = useState(loadViewport);
  const [openClusterId, setOpenClusterId] = useState<string | null>(null);
  const [codeNodeId, setCodeNodeId] = useState<string | null>(null);
  // Palette tool armed for placement: the next canvas click places one node of this kind.
  const [tool, setTool] = useState<PaletteKind | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [projectDialog, setProjectDialog] = useState(false);
  // Calculated outputs stay empty until the user explicitly runs the graph once.
  const [values, setValues] = useState<Record<string, CalcValue>>({});
  // Errors from the last run, shown on the failing nodes.
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Nodes whose result has not been revealed yet in the current run.
  const [pending, setPending] = useState<ReadonlySet<string>>(NO_IDS);
  // Delay nodes counting down their wait right now.
  const [counting, setCounting] = useState<ReadonlySet<string>>(NO_IDS);
  // Exec nodes whose code is running on the backend.
  const [executing, setExecuting] = useState<ReadonlySet<string>>(NO_IDS);
  const timers = useRef<number[]>([]);
  // Identifies the latest run, so a result from a cancelled or replaced run is ignored.
  const runSeq = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);
  // Copied nodes live in memory for this window. The pointer is the last position over the canvas, used as the paste anchor.
  const clipboard = useRef<Clipboard | null>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const { screenToFlowPosition, fitView } = useReactFlow();
  // Written by HoldTracker during a drag; read by the drop handler. A ref keeps the editor from re-rendering.
  const holdLatest = useRef<HoldLatest>({ targetId: null, ready: false });
  const isHoldCandidate = useCallback((id: string) => isOccupiedSingle(doc.nodes, doc.edges, id), [doc]);

  // Hidden members are kept in the document; edges touching them are hidden too.
  // Edges leaving a node that is counting down are drawn as transmitting.
  // Test bindings follow the real edges as dashed lines; they are not part of the document.
  const { nodes, edges } = useMemo(() => {
    const hiddenIds = new Set(doc.nodes.filter((n) => n.hidden).map((n) => n.id));
    return {
      nodes: doc.nodes,
      edges: [
        ...doc.edges.map((e) => ({
          ...e,
          hidden: hiddenIds.has(e.source) || hiddenIds.has(e.target),
          className: counting.has(e.source) ? 'transmitting' : undefined,
        })),
        ...testBindingEdges(doc.nodes),
      ],
    };
  }, [doc, counting]);

  const clearTimers = useCallback(() => {
    for (const t of timers.current) window.clearTimeout(t);
    timers.current = [];
  }, []);

  // Stops the current run and clears its results. A run still waiting for the backend is cancelled.
  const clearRun = useCallback(() => {
    runSeq.current += 1;
    clearTimers();
    setPending(NO_IDS);
    setCounting(NO_IDS);
    setExecuting(NO_IDS);
    setValues({});
    setErrors({});
  }, [clearTimers]);

  // Project folder owned by the backend: autosaves the document and reloads it when it changes on disk.
  const project = useProject({ doc, setDoc, onDocumentReplaced: clearRun });
  const projectView = useMemo(
    () => ({
      graphs: project.graphs,
      active: project.active,
      interfaces: project.interfaces,
      openGraph: (graphPath: string) => void project.selectGraph(graphPath),
    }),
    [project.graphs, project.active, project.interfaces, project.selectGraph],
  );
  const openProjectFolder = useCallback(
    async (path: string) => {
      await project.open(path);
      requestAnimationFrame(() => fitView({ duration: 200 }));
    },
    [project, fitView],
  );

  // The backend computes every value and timing. The results are then revealed on the timeline: each node
  // appears at RUN_FEEDBACK_MS plus its timing, and a delay node counts down only while its own wait runs.
  const run = useCallback(async (mode: RunMode) => {
    clearTimers();
    const seq = ++runSeq.current;
    setValues({});
    setCounting(NO_IDS);
    setPending(new Set(doc.nodes.map((n) => n.id)));
    setExecuting(new Set(doc.nodes.filter((n) => n.type === CALC_EXEC).map((n) => n.id)));
    setErrors({});
    let result: RunResult;
    try {
      result = mode === 'test' ? await testGraph(doc) : await runGraph(doc);
    } catch (err) {
      if (seq === runSeq.current) {
        clearRun();
        window.alert(`计算失败：${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }
    if (seq !== runSeq.current) return;
    setExecuting(NO_IDS);
    const { values: results, timing, errors: failures } = result;
    const after = (ms: number, fn: () => void) => {
      timers.current.push(window.setTimeout(fn, RUN_FEEDBACK_MS + ms));
    };
    for (const n of doc.nodes) {
      const id = n.id;
      const { start, end } = timing[id] ?? { start: 0, end: 0 };
      if ((n.type === CALC_DELAY || n.type === GRAPH_REF) && end > start) {
        after(start, () => setCounting((c) => new Set(c).add(id)));
      }
      // A 读取 node also carries one value per key, stored under `${id}:${keyId}`.
      const own = Object.keys(results).filter((k) => k === id || k.startsWith(`${id}:`));
      after(end, () => {
        setValues((v) => ({ ...v, ...Object.fromEntries(own.map((k) => [k, results[k]])) }));
        if (failures[id] !== undefined) setErrors((e) => ({ ...e, [id]: failures[id] }));
        setPending((p) => without(p, id));
        setCounting((c) => without(c, id));
      });
    }
  }, [doc, clearTimers, clearRun]);

  useEffect(() => clearTimers, [clearTimers]);

  // The play button always runs the project's main graph. Playing from another graph switches to main first,
  // then runs once main is the active document.
  const pendingPlay = useRef(false);
  const playMain = useCallback(() => {
    if (project.path && project.active !== MAIN_GRAPH) {
      pendingPlay.current = true;
      void project.selectGraph(MAIN_GRAPH);
      return;
    }
    void run('play');
  }, [project, run]);
  useEffect(() => {
    if (pendingPlay.current && project.active === MAIN_GRAPH) {
      pendingPlay.current = false;
      void run('play');
    }
  }, [project.active, run]);

  const entries = useMemo(() => testEntries(doc.nodes), [doc.nodes]);

  const updateNode = useCallback(
    (id: string, patch: Record<string, unknown>) =>
      setDoc((d) => ({
        ...d,
        nodes: d.nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)),
      })),
    [setDoc],
  );

  const busy = useMemo(() => new Set([...counting, ...executing]), [counting, executing]);
  const runTest = useCallback(() => void run('test'), [run]);
  const canRun = pending.size === 0;
  const calcContext = useMemo(
    () => ({ values, errors, running: busy, updateNode, entries, runTest, canRun }),
    [values, errors, busy, updateNode, entries, runTest, canRun],
  );

  const reset = useCallback(() => {
    clearRun();
    setDoc((d) => ({ ...d, nodes: resetNumbers(d.nodes) }));
  }, [setDoc, clearRun]);

  // Importing replaces the whole document after the user confirms; the file must be a valid work-graph document.
  const onImportFile = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;
      let next: GraphDocument;
      try {
        next = parseDocument(await file.text());
      } catch (err) {
        window.alert(`导入失败：${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      if (!window.confirm('导入会替换当前的图，确定继续吗？')) return;
      clearRun();
      setDoc(next);
    },
    [setDoc, clearRun],
  );

  // Opening an example replaces the whole document, like an import.
  const openExample = useCallback(
    (raw: unknown) => {
      if (!window.confirm('打开示例会替换当前的图，确定继续吗？')) return;
      clearRun();
      setDoc(readDocument(raw));
    },
    [setDoc, clearRun],
  );

  // Place one node of the armed kind at the clicked canvas point, then disarm the tool.
  const onPaneClick = useCallback(
    (event: ReactMouseEvent) => {
      if (!tool) return;
      const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      setTool(null);
      setDoc((d) => ({
        ...d,
        nodes: [
          ...d.nodes,
          {
            id: `${tool}-${Date.now()}`,
            type: tool,
            position,
            sourcePosition: Position.Right,
            targetPosition: Position.Left,
            data: { ...defaultDataOf(tool) },
          },
        ],
      }));
    },
    [tool, screenToFlowPosition, setDoc],
  );

  // Escape disarms the placement tool.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTool(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const onNodesChange = useCallback(
    (changes: NodeChange[]) =>
      setDoc((d) => {
        // Deleting a cluster removes it and all its members as one unit.
        const removedClusters = changes.flatMap((c) =>
          c.type === 'remove' && d.nodes.some((n) => n.id === c.id && n.type === 'cluster') ? [c.id] : [],
        );
        let base: GraphDocument = d;
        for (const id of removedClusters) base = deleteCluster(base, id);
        const rest = changes.filter((c) => !(c.type === 'remove' && removedClusters.includes(c.id)));

        let nodes = applyNodeChanges(rest, base.nodes);
        // Dragging a cluster moves its hidden members by the same offset.
        for (const c of rest) {
          if (c.type !== 'position' || !c.position) continue;
          const before = base.nodes.find((n) => n.id === c.id);
          if (!before || before.type !== 'cluster') continue;
          const members = (before.data as Partial<ClusterData>).members ?? [];
          const dx = c.position.x - before.position.x;
          const dy = c.position.y - before.position.y;
          if (dx === 0 && dy === 0) continue;
          nodes = nodes.map((n) =>
            members.includes(n.id) ? { ...n, position: { x: n.position.x + dx, y: n.position.y + dy } } : n,
          );
        }
        return { ...base, nodes: nodes.filter((n) => !removedClusters.includes(n.id)) };
      }),
    [setDoc],
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => setDoc((d) => ({ ...d, edges: applyEdgeChanges(changes, d.edges) })),
    [setDoc],
  );

  // A normal connection is added. Dropping on an occupied single-input node replaces its input,
  // but only if the ring was held full. Otherwise the drop is ignored.
  const onConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target) return;
      if (canConnect(doc.nodes, doc.edges, connection)) {
        setDoc((d) => {
          const type = d.nodes.find((n) => n.id === connection.target)?.type;
          // A 子图 input names its 入口 in the handle; calculator inputs take the next free slot.
          const targetHandle =
            type === GRAPH_REF ? connection.targetHandle : nextInputHandle(type, connection.target!, d.edges);
          return { ...d, edges: addEdge({ ...connection, targetHandle }, d.edges) };
        });
        return;
      }
      const now = holdLatest.current;
      if (now.ready && now.targetId === connection.target) {
        const { source, target } = connection;
        setDoc((d) => ({ ...d, edges: replaceInput(d.edges, source, target, connection.targetHandle ?? undefined) }));
      }
    },
    [doc, setDoc],
  );

  // React Flow only fires onConnect for a drop it considers valid. An occupied single-input target is
  // therefore valid here, so the drop reaches onConnect; onConnect then replaces only if the ring is full.
  const isValidConnection = useCallback(
    (connection: { source: string; target: string; targetHandle?: string | null }) =>
      canConnect(doc.nodes, doc.edges, connection) ||
      (connection.source !== connection.target && isOccupiedSingle(doc.nodes, doc.edges, connection.target)),
    [doc],
  );
  // 打组: wrap the selected nodes into one cluster.
  const cluster = useCallback(() => {
    setDoc((d) => {
      const ids = d.nodes.filter((n) => n.selected).map((n) => n.id);
      return createCluster(d, ids, `cluster-${Date.now()}`, 'Cluster');
    });
  }, [setDoc]);

  // 拆散: dissolve the selected clusters. It never deletes members.
  const uncluster = useCallback(() => {
    setDoc((d) => d.nodes.reduce((acc, n) => (n.selected && n.type === 'cluster' ? dissolveCluster(acc, n.id) : acc), d));
  }, [setDoc]);

  // Copies the given nodes, with the edges between them, into the window clipboard.
  const copyNodeList = useCallback(
    (nodes: Node[]) => {
      const clip = copyNodes(nodes, doc.edges);
      if (clip) clipboard.current = clip;
    },
    [doc.edges],
  );

  // Pastes the clipboard at the mouse position, or next to the original if the mouse has not been over the canvas.
  const paste = useCallback(() => {
    const clip = clipboard.current;
    if (!clip) return;
    const anchor = pointer.current ? screenToFlowPosition(pointer.current) : undefined;
    const next = pasteClipboard(clip, anchor);
    setDoc((d) => ({
      ...d,
      nodes: [...d.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)), ...next.nodes],
      edges: [...d.edges, ...next.edges],
    }));
  }, [setDoc, screenToFlowPosition]);

  // Right-click menu for the canvas, a node, or a selection. A node that is not yet selected becomes the selection.
  const openMenu = useCallback(
    (event: PointerLike, clickedId?: string) => {
      event.preventDefault();
      const clicked = clickedId ? doc.nodes.find((n) => n.id === clickedId) : undefined;
      const replaceSelection = clicked !== undefined && !clicked.selected;
      if (replaceSelection) {
        setDoc((d) => ({ ...d, nodes: d.nodes.map((n) => ({ ...n, selected: n.id === clickedId })) }));
      }
      const selected = replaceSelection ? [clicked] : doc.nodes.filter((n) => n.selected && !n.hidden);
      const canGroup = selected.filter((n) => n.type !== 'cluster').length >= 2;
      const canUngroup = selected.some((n) => n.type === 'cluster');
      const items: MenuItem[] = [];
      items.push(
        { label: '打组', hint: 'Ctrl+G', disabled: !canGroup, onSelect: cluster },
        { label: '拆散', hint: 'Ctrl+Shift+G', disabled: !canUngroup, onSelect: uncluster },
      );
      const copyable = selected.some((n) => n.type !== 'cluster' && !n.hidden);
      items.push(
        { label: '复制', hint: 'Ctrl+C', disabled: !copyable, onSelect: () => copyNodeList(selected) },
        { label: '粘贴', hint: 'Ctrl+V', disabled: !clipboard.current, onSelect: paste },
      );
      if (clicked?.type === CALC_EXEC) {
        const execId = clicked.id;
        items.push({ label: '编辑代码', onSelect: () => setCodeNodeId(execId) });
      }
      setMenu({ x: event.clientX, y: event.clientY, items });
    },
    [doc, setDoc, cluster, uncluster, copyNodeList, paste],
  );

  const closeMenu = useCallback(() => setMenu(null), []);

  // The dialog follows the live document; it closes by itself if the node is deleted.
  const codeNode = codeNodeId ? doc.nodes.find((n) => n.id === codeNodeId && n.type === CALC_EXEC) : undefined;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'g') return;
      event.preventDefault();
      if (event.shiftKey) uncluster();
      else cluster();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [cluster, uncluster]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || isEditableTarget(event.target)) return;
      const key = event.key.toLowerCase();
      if (key === 'c') {
        copyNodeList(doc.nodes.filter((n) => n.selected));
      } else if (key === 'v') {
        event.preventDefault();
        paste();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [doc.nodes, copyNodeList, paste]);

  const onNodeDoubleClick = useCallback(
    (_: unknown, node: Node) => {
      if (node.type === 'cluster') setOpenClusterId(node.id);
      if (node.type === GRAPH_REF) {
        const target = (node.data as { path?: string }).path;
        if (target) void project.selectGraph(target);
      }
    },
    [project],
  );

  // The title opens the file menu, below the title, reusing the context menu.
  const openFileMenu = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      const items: MenuItem[] = [
        { label: '打开项目文件夹…', onSelect: () => setProjectDialog(true) },
      ];
      if (project.path) {
        items.push({ label: '关闭项目', onSelect: () => void project.close() });
        const graphItems: MenuItem[] = project.graphs.map((graph) => {
          const marks = [
            graph === MAIN_GRAPH ? '主图' : '',
            graph === project.active ? '当前' : '',
          ].filter(Boolean);
          return {
            label: marks.length > 0 ? `${graph}（${marks.join('，')}）` : graph,
            onSelect: () => void project.selectGraph(graph),
          };
        });
        graphItems.push({
          label: '新建图…',
          onSelect: () => {
            const name = window.prompt('新图文件名', 'untitled.wg.json');
            if (name) void project.createGraph(name);
          },
        });
        if (project.active) {
          const activeGraph = project.active;
          graphItems.push({
            label: '删除当前图',
            onSelect: () => {
              if (window.confirm(`删除 ${activeGraph}？`)) void project.deleteGraph(activeGraph);
            },
          });
        }
        items.push({ label: '图', onSelect: () => {}, children: graphItems });
      }
      items.push(
        { label: '导入', onSelect: () => fileInput.current?.click() },
        { label: '导出', onSelect: () => downloadDocument(doc) },
        {
          label: '示例',
          onSelect: () => {},
          children: EXAMPLES.map((ex) => ({ label: ex.label, onSelect: () => openExample(ex.document) })),
        },
      );
      setMenu({ x: rect.left, y: rect.bottom + 4, items });
    },
    [doc, openExample, project],
  );

  const pick = (kind: PaletteKind) => setTool((t) => (t === kind ? null : kind));
  const toolButton = (kind: PaletteKind, label: string) => (
    <button
      key={kind}
      type="button"
      aria-pressed={tool === kind}
      className={tool === kind ? 'armed' : undefined}
      onClick={() => pick(kind)}
    >
      <PixelIcon kind={kind} />
      {label}
    </button>
  );

  return (
    <CalcContext.Provider value={calcContext}>
      <div className="app">
        <header className="app-header">
          <button type="button" className="app-title" aria-haspopup="menu" onClick={openFileMenu}>
            work-graph
          </button>
          {project.path && (
            <span className="project-badge" title={project.path}>
              {folderName(project.path)}
            </span>
          )}
          {project.active && (
            <span className="graph-badge" title={`当前图：${project.active}`}>
              {project.active}
            </span>
          )}
          {project.error && (
            <span className="project-error-badge" title={project.error} onClick={project.clearError}>
              {project.error}
            </span>
          )}
          <input ref={fileInput} type="file" accept=".json,.wg.json,application/json" hidden onChange={onImportFile} />
          <div className="toolbar playback" role="group" aria-label="播放与重置">
            <button type="button" onClick={playMain} disabled={pending.size > 0} aria-busy={pending.size > 0}>
              {pending.size > 0 ? '运行中…' : '播放'}
            </button>
            <button type="button" onClick={reset}>重置</button>
          </div>
          <div className="toolbar edit" role="toolbar" aria-label="放置工具">
            {toolButton(BOUNDARY_IN, '入口')}
            {toolButton(BOUNDARY_OUT, '出口')}
            {NODE_KINDS.filter((k) => k.palette).map((k) => toolButton(k.type, k.label))}
            {toolButton(NOTE, '注释')}
            {toolButton(GRAPH_REF, '子图')}
            {toolButton(CALC_TEST_INPUT, '测试输入')}
          </div>
        </header>
        <main
          className={`canvas${tool ? ' placing' : ''}`}
          onMouseMove={(e) => {
            pointer.current = { x: e.clientX, y: e.clientY };
          }}
          onMouseLeave={() => {
            pointer.current = null;
          }}
        >
          <ProjectContext.Provider value={projectView}>
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              isValidConnection={isValidConnection}
              connectionRadius={48}
              onNodeDoubleClick={onNodeDoubleClick}
              onNodeContextMenu={(event, node) => openMenu(event, node.id)}
              onSelectionContextMenu={(event) => openMenu(event)}
              onPaneContextMenu={(event) => openMenu(event)}
              onPaneClick={onPaneClick}
              selectionOnDrag
              panOnDrag={[1, 2]}
              deleteKeyCode={['Delete']}
              defaultViewport={initialViewport ?? undefined}
              fitView={initialViewport === null}
              onMove={(_, viewport) => saveViewport(viewport)}
            >
              <Background />
              <Controls />
              <HoldTracker isCandidate={isHoldCandidate} latest={holdLatest} />
            </ReactFlow>
          </ProjectContext.Provider>
        </main>
        {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={closeMenu} />}
        {projectDialog && (
          <ProjectDialog
            initialPath={project.path}
            onBrowse={project.pick}
            onOpen={openProjectFolder}
            onClose={() => setProjectDialog(false)}
          />
        )}
        {openClusterId && (
          <ClusterDialog doc={doc} clusterId={openClusterId} onClose={() => setOpenClusterId(null)} />
        )}
        {codeNode && (
          <CodeDialog
            code={(codeNode.data as Partial<ExecData>).code ?? ''}
            output={values[codeNode.id]}
            onChange={(code) => updateNode(codeNode.id, { code })}
            onClose={() => setCodeNodeId(null)}
          />
        )}
      </div>
    </CalcContext.Provider>
  );
}

export function App() {
  return (
    <ReactFlowProvider>
      <Editor />
    </ReactFlowProvider>
  );
}
