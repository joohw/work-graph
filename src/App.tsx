import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type MouseEvent as ReactMouseEvent,
  type SetStateAction,
} from 'react';
import {
  Background,
  ConnectionLineType,
  ControlButton,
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
import { CodeDialog } from './calc/CodeDialog';
import { AlertDialog } from './AlertDialog';
import { ContextMenu, type MenuItem } from './ContextMenu';
import { HoldTracker } from './HoldTracker';
import type { HoldLatest } from './useHoldToReplace';
import { NOTE } from './NoteNode';
import { CALC_DELAY, CALC_EXEC, CALC_TEST_INPUT, NODE_KINDS, canConnect, hasNamedInputs, isOccupiedSingle, kindOf, nextInputHandle, replaceInput, testBindingEdges, testEntries, type CalcValue, type ExecData } from './calc/calc';
import {
  pauseRun,
  resumeRun,
  startRun,
  stepLayer,
  stepNode,
  stopRun,
  type RunProgress,
} from './calc/api';
import { followRun, type RunFollow } from './calc/follow';
import { CalcContext } from './calc/context';
import { newId } from '../engine/document';
import { BOUNDARY_IN, BOUNDARY_OUT, CLUSTER } from './graph/boundary';
import { arrange, keepApart, type ArrangeKind } from './graph/arrange';
import { UndoStack, type EditOptions } from './graph/history';
import {
  docAt,
  groupDocument,
  localKeys,
  localRecord,
  nodePaths,
  resetDocument,
  scopeTrail,
  ungroupDocument,
  validScope,
  writeAt,
} from './graph/cluster';
import {
  downloadDocument,
  initialDocument,
  parseDocument,
  serializeDocument,
  useSharedDocument,
  type GraphDocument,
} from './graph/store';
import { EXAMPLES } from './examples';
import { lastRunKey, loadLastRun, saveLastRun, clearLastRun } from './graph/lastRun';
import { loadViewport, saveViewport, viewportKey } from './graph/viewport';
import { PixelIcon } from './calc/PixelIcon';
import { LayerIcon, PauseIcon, PlayIcon, ResetIcon, StepIcon } from './PlaybackIcons';
import { copyNodes, pasteClipboard, type Clipboard } from './graph/clipboard';
import { nodeTypes } from './nodeTypes';
import { edgeTypes } from './edgeTypes';
import { examplePath } from './project/api';
import { ProjectDialog } from './project/ProjectDialog';
import { MAIN_GRAPH, useProject } from './project/useProject';
import { ProjectContext } from './project/context';
import { GRAPH_REF } from './graphRef';

// A palette entry is a node type: calculator kinds come from NODE_KINDS, the rest are listed below.
type PaletteKind = string;

// Play runs the graph from its own sources; test feeds its test inputs to its 入口 nodes.
type RunMode = 'play' | 'test';

const NO_IDS: ReadonlySet<string> = new Set<string>();

// Wires are routed around the other nodes, at 0°, 45° and 90°.
const WIRE_SHAPE = { type: 'routed' } as const;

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

// Which step a stepping run advances: one top-level node, or one layer.
type StepUnit = 'node' | 'layer';

// Active persistent run while it can still be paused/resumed.
type ActiveRunState = { id: string; status: 'running' | 'paused' };

// Typing in a field keeps its own copy and paste.
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

// Two documents hold the same nodes and wires, object for object. An edit that changes nothing is not recorded.
function sameLevel(a: GraphDocument, b: GraphDocument): boolean {
  return (
    a.nodes.length === b.nodes.length &&
    a.edges.length === b.edges.length &&
    a.nodes.every((n, i) => n === b.nodes[i]) &&
    a.edges.every((e, i) => e === b.edges[i])
  );
}

function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

// Graph files are shown without the .wg.json suffix.
function graphName(path: string): string {
  return path.replace(/\.wg\.json$/i, '');
}

function Editor() {
  const [root, setRoot] = useSharedDocument(initialDocument);
  // Undo history of the whole document. The ref is the document as last committed, so edits in one event see each other.
  const [history] = useState(() => new UndoStack<GraphDocument>());
  const rootRef = useRef(root);
  rootRef.current = root;
  // Clusters the canvas has opened, outermost first. Empty means the top graph.
  const [scope, setScope] = useState<string[]>([]);
  const [codeNodeId, setCodeNodeId] = useState<string | null>(null);
  // Palette tool armed for placement: the next canvas click places one node of this kind.
  const [tool, setTool] = useState<PaletteKind | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [projectDialog, setProjectDialog] = useState(false);
  const [alertText, setAlertText] = useState<string | null>(null);
  // Calculated outputs stay empty until the user explicitly runs the graph once.
  const [values, setValues] = useState<Record<string, CalcValue>>({});
  // Errors from the last run, shown on the failing nodes.
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Nodes that failed on their own computation in the last run.
  const [failed, setFailed] = useState<ReadonlySet<string>>(NO_IDS);
  // Nodes whose result has not been revealed yet in the current run.
  const [pending, setPending] = useState<ReadonlySet<string>>(NO_IDS);
  // The persistent backend run currently executing, so the play button can pause/resume it.
  const [activeRun, setActiveRun] = useState<ActiveRunState | null>(null);
  const activeRunRef = useRef<ActiveRunState | null>(null);
  // The event stream of the run on screen. Closing it stops asking for its results.
  const followRef = useRef<RunFollow | null>(null);
  const [controlBusy, setControlBusy] = useState(false);
  // Delay nodes counting down their wait right now.
  const [counting, setCounting] = useState<ReadonlySet<string>>(NO_IDS);
  // Exec nodes whose code is running on the backend.
  const [executing, setExecuting] = useState<ReadonlySet<string>>(NO_IDS);
  // A stepping run that has ended: stepping starts again after a play run, or a reset.
  const [stepEnded, setStepEnded] = useState(false);
  const timers = useRef<number[]>([]);
  // Identifies the latest run, so a result from a cancelled or replaced run is ignored.
  const runSeq = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);
  // Copied nodes live in memory for this window. The pointer is the last position over the canvas, used as the paste anchor.
  const clipboard = useRef<Clipboard | null>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const { screenToFlowPosition, fitView, deleteElements } = useReactFlow();
  // Written by HoldTracker during a drag; read by the drop handler. A ref keeps the editor from re-rendering.
  const holdLatest = useRef<HoldLatest>({ targetId: null, ready: false });
  // The open graph: the top graph, or the inside of the clusters in the scope.
  const at = useMemo(() => validScope(root, scope), [root, scope]);
  const doc = useMemo(() => docAt(root, at), [root, at]);
  // Content of the document, ignoring canvas-only updates such as measured node sizes and selection.
  const rootSignature = useMemo(() => JSON.stringify(serializeDocument(root)), [root]);
  // Every change to the document comes through here, so the undo history sees each edit. Without options, the change is
  // an edit; see EditOptions for selection, measurement, and loaded files.
  const commitRoot = useCallback(
    (next: GraphDocument, options?: EditOptions) => {
      const current = rootRef.current;
      if (options?.track === 'reset') history.reset();
      if (sameLevel(current, next)) return;
      if (!options?.track) history.record(current, options?.merge);
      rootRef.current = next;
      setRoot(next);
    },
    [history, setRoot],
  );

  // Edits act on the open graph; the top graph is written back around it, so the document stays one tree.
  const setDoc = useCallback(
    (update: SetStateAction<GraphDocument>, options?: EditOptions) => {
      const current = rootRef.current;
      const inside = validScope(current, at);
      const level = docAt(current, inside);
      const edited = typeof update === 'function' ? update(level) : update;
      if (sameLevel(level, edited)) return;
      commitRoot(writeAt(current, inside, edited), options);
    },
    [at, commitRoot],
  );
  const isHoldCandidate = useCallback((id: string) => isOccupiedSingle(doc.nodes, doc.edges, id), [doc]);

  // Edges leaving a node that is counting down are drawn as transmitting.
  // Test bindings follow the real edges as dashed lines; they are not part of the document, and they only apply at the top graph.
  const { nodes, edges } = useMemo(() => {
    const running = new Set(localKeys(counting, at));
    return {
      nodes: doc.nodes,
      edges: [
        ...doc.edges.map((e) => ({ ...e, ...WIRE_SHAPE, className: running.has(e.source) ? 'transmitting' : undefined })),
        ...(at.length === 0 ? testBindingEdges(root.nodes) : []).map((e) => ({ ...e, ...WIRE_SHAPE })),
      ],
    };
  }, [doc, root.nodes, counting, at]);

  const clearTimers = useCallback(() => {
    for (const t of timers.current) window.clearTimeout(t);
    timers.current = [];
  }, []);

  // Stops the current run and clears its results. A run still waiting for the backend is cancelled.
  const clearRun = useCallback(() => {
    runSeq.current += 1;
    clearTimers();
    followRef.current?.close();
    followRef.current = null;
    const active = activeRunRef.current;
    if (active) void stopRun(active.id).catch(() => {});
    activeRunRef.current = null;
    setActiveRun(null);
    setControlBusy(false);
    setStepEnded(false);
    setPending(NO_IDS);
    setCounting(NO_IDS);
    setExecuting(NO_IDS);
    setValues({});
    setErrors({});
    setFailed(NO_IDS);
  }, [clearTimers]);

  // Project folder owned by the backend: autosaves the top graph and reloads it when it changes on disk.
  const project = useProject({ doc: root, setDoc: commitRoot, onDocumentReplaced: clearRun });
  // The latest result is cached per project graph, so refreshing/reopening the graph restores the display state
  // while an edit that changes the document still invalidates it.
  const runStorageKey = useMemo(() => lastRunKey(project.path, project.active), [project.path, project.active]);
  const resultSignature = useRef<string | null>(null);
  useEffect(() => {
    const token = `${runStorageKey}::${rootSignature}`;
    if (resultSignature.current === token) return;
    resultSignature.current = token;
    clearRun();
    const saved = loadLastRun(runStorageKey, rootSignature);
    if (!saved) return;
    setValues(saved.result.values ?? {});
    setErrors(saved.result.errors ?? {});
    setFailed(new Set(saved.result.failed ?? []));
  }, [rootSignature, runStorageKey, clearRun]);
  // Switching the graph file closes its clusters.
  useEffect(() => setScope([]), [project.active]);
  const projectView = useMemo(
    () => ({
      graphs: project.graphs,
      active: project.active,
      interfaces: project.interfaces,
      openGraph: (graphPath: string) => void project.selectGraph(graphPath),
    }),
    [project.graphs, project.active, project.interfaces, project.selectGraph],
  );
  const viewKey = useMemo(() => viewportKey(project.path, project.active), [project.path, project.active]);
  const initialViewport = useMemo(() => loadViewport(viewKey), [viewKey]);
  const openProjectFolder = useCallback(
    async (path: string) => {
      await project.open(path);
    },
    [project],
  );

  // The canvas follows the backend run as it executes: the node running now is busy, each node shows its result as soon
  // as it settles, and a paused run stays on the step it has reached. A stepping run starts paused and takes its first step.
  const run = useCallback(async (mode: RunMode, first?: StepUnit) => {
    clearTimers();
    const seq = ++runSeq.current;
    followRef.current?.close();
    followRef.current = null;
    const previous = activeRunRef.current;
    if (previous) void stopRun(previous.id).catch(() => {});
    activeRunRef.current = null;
    setActiveRun(null);
    setControlBusy(false);
    setStepEnded(false);
    setValues({});
    setCounting(NO_IDS);
    setExecuting(NO_IDS);
    setErrors({});
    setFailed(NO_IDS);
    const all = nodePaths(root);
    setPending(new Set(all.map((p) => p.key)));
    let shown = '';
    const show = (progress: RunProgress) => {
      const text = JSON.stringify(progress);
      if (text === shown) return;
      shown = text;
      const settled = new Set(Object.keys(progress.result.timing));
      const running = new Set(progress.running);
      setValues(progress.result.values);
      setErrors(progress.result.errors);
      setFailed(new Set(progress.result.failed));
      setExecuting(running);
      setCounting(
        new Set(all.filter((p) => running.has(p.key) && (p.node.type === CALC_DELAY || p.node.type === GRAPH_REF)).map((p) => p.key)),
      );
      setPending(new Set(all.filter((p) => !settled.has(p.key)).map((p) => p.key)));
    };
    let progress: RunProgress;
    try {
      const started = await startRun(root, mode, first !== undefined);
      if (seq !== runSeq.current) {
        void stopRun(started.id).catch(() => {});
        return;
      }
      const track = (status: ActiveRunState['status']) => {
        const current = activeRunRef.current;
        if (current?.id !== started.id || current.status === status) return;
        activeRunRef.current = { id: started.id, status };
        setActiveRun(activeRunRef.current);
      };
      activeRunRef.current = { id: started.id, status: started.status === 'paused' ? 'paused' : 'running' };
      setActiveRun(activeRunRef.current);
      if (first) {
        const stepped = await (first === 'layer' ? stepLayer(started.id) : stepNode(started.id));
        if (seq !== runSeq.current) {
          void stopRun(started.id).catch(() => {});
          return;
        }
        track(stepped.status === 'paused' ? 'paused' : 'running');
      }
      const follow = followRun(started.id, (next) => {
        if (seq !== runSeq.current) return;
        show(next);
        track(next.run.status === 'paused' ? 'paused' : 'running');
      });
      followRef.current = follow;
      const settled = await follow.done;
      if (followRef.current === follow) followRef.current = null;
      if (!settled || seq !== runSeq.current) {
        if (seq !== runSeq.current) void stopRun(started.id).catch(() => {});
        return;
      }
      progress = settled;
      activeRunRef.current = null;
      setActiveRun(null);
      setControlBusy(false);
      if (progress.error) throw new Error(progress.error);
    } catch (err) {
      if (seq === runSeq.current) {
        clearRun();
        setAlertText(`计算失败：${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }
    if (seq !== runSeq.current) return;
    setPending(NO_IDS);
    setExecuting(NO_IDS);
    setCounting(NO_IDS);
    if (first) setStepEnded(true);
    saveLastRun(runStorageKey, { signature: rootSignature, mode, at: Date.now(), result: progress.result });
  }, [root, clearTimers, clearRun, rootSignature, runStorageKey]);

  // Pause/resume the persistent backend run through the play button while a run is active.
  const togglePause = useCallback(async () => {
    const current = activeRunRef.current;
    if (!current || controlBusy) return;
    setControlBusy(true);
    try {
      const updated = current.status === 'running' ? await pauseRun(current.id) : await resumeRun(current.id);
      if (activeRunRef.current?.id !== current.id) return;
      const next: ActiveRunState = { id: current.id, status: updated.status === 'paused' ? 'paused' : 'running' };
      activeRunRef.current = next;
      setActiveRun(next);
    } catch (err) {
      setAlertText(`暂停/继续失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setControlBusy(false);
    }
  }, [controlBusy]);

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

  // Step and layer advance the paused run. With no run, they start one that holds before its first node and takes that step.
  const advance = useCallback(
    async (unit: StepUnit) => {
      const current = activeRunRef.current;
      if (!current) {
        if (!stepEnded) void run('play', unit);
        return;
      }
      if (current.status !== 'paused' || controlBusy) return;
      setControlBusy(true);
      try {
        const updated = unit === 'layer' ? await stepLayer(current.id) : await stepNode(current.id);
        if (activeRunRef.current?.id !== current.id) return;
        const next: ActiveRunState = { id: current.id, status: updated.status === 'paused' ? 'paused' : 'running' };
        activeRunRef.current = next;
        setActiveRun(next);
      } catch (err) {
        setAlertText(`单步失败：${err instanceof Error ? err.message : String(err)}`);
      } finally {
        setControlBusy(false);
      }
    },
    [run, stepEnded, controlBusy],
  );

  // Like play, stepping works on the project's main graph.
  const pendingAdvance = useRef<StepUnit | null>(null);
  const advanceMain = useCallback(
    (unit: StepUnit) => {
      if (project.path && project.active !== MAIN_GRAPH) {
        pendingAdvance.current = unit;
        void project.selectGraph(MAIN_GRAPH);
        return;
      }
      void advance(unit);
    },
    [project, advance],
  );
  useEffect(() => {
    if (pendingAdvance.current && project.active === MAIN_GRAPH) {
      const unit = pendingAdvance.current;
      pendingAdvance.current = null;
      void advance(unit);
    }
  }, [project.active, advance]);


  // Test runs bind their inputs to the 入口 nodes of the top graph.
  const entries = useMemo(() => testEntries(root.nodes), [root.nodes]);

  // Typing in a field sends one change per key: consecutive changes to one node are one undo step.
  const updateNode = useCallback(
    (id: string, patch: Record<string, unknown>) =>
      setDoc(
        (d) => ({
          ...d,
          nodes: d.nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)),
        }),
        { merge: `data:${id}` },
      ),
    [setDoc],
  );

  // Results and running state of the open graph, keyed by its own node ids.
  const shown = useMemo(() => ({ values: localRecord(values, at), errors: localRecord(errors, at) }), [values, errors, at]);
  const trail = useMemo(() => scopeTrail(root, at), [root, at]);
  const busy = useMemo(() => new Set(localKeys([...counting, ...executing], at)), [counting, executing, at]);
  // Nodes that have a result in the current run get a green border. A node with ports counts through its port keys.
  const ran = useMemo(() => {
    const ids = new Set<string>();
    for (const key of Object.keys(shown.values)) ids.add(key.split(':')[0]);
    return ids;
  }, [shown.values]);
  const failedShown = useMemo(() => new Set(localKeys(failed, at)), [failed, at]);
  const flowNodes = useMemo(
    () =>
      nodes.map((n) => {
        const classes = [n.className, ran.has(n.id) ? 'ran' : '', failedShown.has(n.id) ? 'failed' : '']
          .filter(Boolean)
          .join(' ');
        return classes ? { ...n, className: classes } : n;
      }),
    [nodes, ran, failedShown],
  );
  const runTest = useCallback(() => void run('test'), [run]);
  const canRun = pending.size === 0;
  const calcContext = useMemo(
    () => ({ values: shown.values, errors: shown.errors, running: busy, updateNode, entries, runTest, canRun }),
    [shown, busy, updateNode, entries, runTest, canRun],
  );

  const reset = useCallback(() => {
    clearRun();
    clearLastRun(runStorageKey);
    commitRoot(resetDocument(rootRef.current));
  }, [commitRoot, clearRun, runStorageKey]);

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
        setAlertText(`导入失败：${err instanceof Error ? err.message : String(err)}`);
        return;
      }
      if (!window.confirm('导入会替换当前的图，确定继续吗？')) return;
      clearRun();
      setScope([]);
      commitRoot(next);
    },
    [commitRoot, clearRun],
  );

  // Opening an example opens its folder as the project, so the example's main graph is the one shown.
  const openExample = useCallback(
    async (folder: string) => {
      if (!window.confirm('打开示例会切换到示例项目，确定继续吗？')) return;
      try {
        const { path } = await examplePath(folder);
        await project.close();
        await openProjectFolder(path);
      } catch (err) {
        setAlertText(`打开示例失败：${err instanceof Error ? err.message : String(err)}`);
      }
    },
    [project, openProjectFolder],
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
            id: newId(tool),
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

  // A dragged node keeps its space: the nodes it lands on are pushed out of the way, so nothing ends up overlapping.
  // One drag is one undo step: its frames share a merge key until the node is let go.
  const dragKey = useRef<string | null>(null);
  const dragCount = useRef(0);
  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      let merge: string | undefined;
      if (changes.some((c) => c.type === 'position')) {
        const dragging = changes.some((c) => c.type === 'position' && c.dragging);
        if (dragging && dragKey.current === null) dragKey.current = `drag-${++dragCount.current}`;
        merge = dragKey.current ?? undefined;
        if (!dragging) dragKey.current = null;
      }
      setDoc(
        (d) => {
          const nodes = applyNodeChanges(changes, d.nodes);
          const moved = new Set(changes.flatMap((c) => (c.type === 'position' && c.position ? [c.id] : [])));
          return { ...d, nodes: moved.size > 0 ? keepApart(nodes, moved) : nodes };
        },
        changes.some((c) => c.type !== 'select' && c.type !== 'dimensions') ? { merge } : { track: 'skip' },
      );
    },
    [setDoc],
  );

  // Wires added or removed are edits; selecting a wire is not.
  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) =>
      setDoc(
        (d) => ({ ...d, edges: applyEdgeChanges(changes, d.edges) }),
        changes.some((c) => c.type !== 'select') ? undefined : { track: 'skip' },
      ),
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
          // A 子图 or cluster input names its 入口 in the handle, and a named input names its own; other inputs take the next free slot.
          const named = hasNamedInputs(type);
          const targetHandle = named ? connection.targetHandle : nextInputHandle(type, connection.target!, d.edges);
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
  // 打组: wrap the selected nodes into one cluster. Nothing happens when the selection cannot be grouped.
  const cluster = useCallback(() => {
    const edit = groupDocument(doc, doc.nodes.filter((n) => n.selected).map((n) => n.id), 'Cluster');
    if (edit.ok) setDoc(edit.doc);
  }, [doc, setDoc]);

  // 拆散: dissolve the selected clusters. Their inside moves back into this graph.
  const uncluster = useCallback(() => {
    let next = doc;
    for (const n of doc.nodes) {
      if (!n.selected || n.type !== CLUSTER) continue;
      const edit = ungroupDocument(next, n.id);
      if (!edit.ok) return;
      next = edit.doc;
    }
    setDoc(next);
  }, [doc, setDoc]);

  // 排布: lays out the selected nodes, or every node of the open graph when fewer than two are selected.
  const arrangeNodes = useCallback(
    (kind: ArrangeKind) => {
      const selected = doc.nodes.filter((n) => n.selected);
      const subset = selected.length > 1 ? selected : doc.nodes;
      const ids = new Set(subset.map((n) => n.id));
      const arranged = arrange(subset, doc.edges.filter((e) => ids.has(e.source) && ids.has(e.target)), kind);
      const positions = new Map(arranged.map((n) => [n.id, n.position] as const));
      setDoc((d) => ({
        ...d,
        nodes: d.nodes.map((n) => (positions.has(n.id) ? { ...n, position: positions.get(n.id)! } : n)),
      }));
    },
    [doc, setDoc],
  );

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

  // 撤销 and 重做 step through the document history. Undo can bring back a moved node's place, a deleted node, or a loaded graph.
  const undo = useCallback(() => {
    const previous = history.undo(rootRef.current);
    if (!previous) return;
    rootRef.current = previous;
    setRoot(previous);
  }, [history, setRoot]);

  const redo = useCallback(() => {
    const next = history.redo(rootRef.current);
    if (!next) return;
    rootRef.current = next;
    setRoot(next);
  }, [history, setRoot]);

  // 剪切: copies the nodes, then deletes them the way the Delete key does, with their wires.
  const cut = useCallback(
    (nodes: Node[]) => {
      if (nodes.length === 0) return;
      copyNodeList(nodes);
      void deleteElements({ nodes });
    },
    [copyNodeList, deleteElements],
  );

  // 全选: selects every node and wire of the open graph. Selection is not an edit.
  const selectAll = useCallback(
    () =>
      setDoc(
        (d) => ({
          ...d,
          nodes: d.nodes.map((n) => (n.selected ? n : { ...n, selected: true })),
          edges: d.edges.map((e) => (e.selected ? e : { ...e, selected: true })),
        }),
        { track: 'skip' },
      ),
    [setDoc],
  );

  // Right-click menu for the canvas, a node, or a selection. A node that is not yet selected becomes the selection.
  const openMenu = useCallback(
    (event: PointerLike, clickedId?: string) => {
      event.preventDefault();
      const clicked = clickedId ? doc.nodes.find((n) => n.id === clickedId) : undefined;
      const replaceSelection = clicked !== undefined && !clicked.selected;
      if (replaceSelection) {
        setDoc((d) => ({ ...d, nodes: d.nodes.map((n) => ({ ...n, selected: n.id === clickedId })) }), { track: 'skip' });
      }
      const selected = replaceSelection ? [clicked] : doc.nodes.filter((n) => n.selected);
      // A group takes ordinary nodes only: a cluster does not nest, and a 入口 or 出口 is a port, not a member.
      const canGroup =
        selected.length >= 2 && selected.every((n) => n.type !== CLUSTER && n.type !== BOUNDARY_IN && n.type !== BOUNDARY_OUT);
      const canUngroup = selected.some((n) => n.type === CLUSTER);
      const items: MenuItem[] = [];
      items.push(
        { label: '打组', hint: 'Ctrl+G', disabled: !canGroup, onSelect: cluster },
        { label: '拆散', hint: 'Ctrl+Shift+G', disabled: !canUngroup, onSelect: uncluster },
      );
      items.push(
        { label: '撤销', hint: 'Ctrl+Z', disabled: !history.canUndo, onSelect: undo },
        { label: '重做', hint: 'Ctrl+Y', disabled: !history.canRedo, onSelect: redo },
      );
      items.push(
        { label: '剪切', hint: 'Ctrl+X', disabled: selected.length === 0, onSelect: () => cut(selected) },
        { label: '复制', hint: 'Ctrl+C', disabled: selected.length === 0, onSelect: () => copyNodeList(selected) },
        { label: '粘贴', hint: 'Ctrl+V', disabled: !clipboard.current, onSelect: paste },
        { label: '全选', hint: 'Ctrl+A', disabled: doc.nodes.length === 0, onSelect: selectAll },
      );
      items.push({
        label: '排布',
        disabled: doc.nodes.length < 2,
        onSelect: () => {},
        children: [
          { label: '按层排布', onSelect: () => arrangeNodes('layered') },
          { label: '网格排布', onSelect: () => arrangeNodes('grid') },
        ],
      });
      if (clicked?.type === CALC_EXEC) {
        const execId = clicked.id;
        items.push({ label: '编辑代码', onSelect: () => setCodeNodeId(execId) });
      }
      if (clicked && (clicked.type === BOUNDARY_IN || clicked.type === BOUNDARY_OUT)) {
        const boundaryId = clicked.id;
        const boundaryData = clicked.data as { label?: string; type?: string };
        const isEntry = clicked.type === BOUNDARY_IN;
        const currentLabel = boundaryData.label || (isEntry ? '入口' : '出口');
        const currentType = boundaryData.type ?? 'any';
        items.push({
          label: '编辑端口',
          onSelect: () => {},
          children: [
            {
              label: '重命名…',
              onSelect: () => {
                const next = window.prompt('端口名称', currentLabel);
                if (next === null) return;
                updateNode(boundaryId, { label: next.trim() || currentLabel });
              },
            },
            ...(['any', 'number', 'text', 'matrix'] as const).map((value) => ({
              label: `类型：${{ any: '任意', number: '数字', text: '文本', matrix: '矩阵' }[value]}`,
              hint: value === currentType ? '当前' : undefined,
              onSelect: () => updateNode(boundaryId, { type: value }),
            })),
          ],
        });
      }
      setMenu({ x: event.clientX, y: event.clientY, items });
    },
    [doc, setDoc, cluster, uncluster, copyNodeList, paste, arrangeNodes, updateNode, history, undo, redo, cut, selectAll],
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
      const selected = doc.nodes.filter((n) => n.selected);
      if (key === 'c') {
        copyNodeList(selected);
      } else if (key === 'x') {
        event.preventDefault();
        cut(selected);
      } else if (key === 'v') {
        event.preventDefault();
        paste();
      } else if (key === 'z' && !event.shiftKey) {
        event.preventDefault();
        undo();
      } else if (key === 'y' || (key === 'z' && event.shiftKey)) {
        event.preventDefault();
        redo();
      } else if (key === 'a') {
        event.preventDefault();
        selectAll();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [doc.nodes, copyNodeList, paste, cut, undo, redo, selectAll]);

  // Moves the canvas to a scope of clusters, and fits the view to what it shows.
  const goTo = useCallback(
    (next: string[]) => {
      setScope(next);
      requestAnimationFrame(() => fitView({ duration: 200 }));
    },
    [fitView],
  );

  const onNodeDoubleClick = useCallback(
    (_: unknown, node: Node) => {
      if (node.type === CLUSTER) goTo([...at, node.id]);
      if (node.type === GRAPH_REF) {
        const target = (node.data as { path?: string }).path;
        if (target) void project.selectGraph(target);
      }
    },
    [project, at, goTo],
  );

  // Asks for a file name for a new graph and creates it in the open project.
  const promptNewGraph = useCallback(() => {
    const name = window.prompt('新图文件名', 'untitled.wg.json');
    if (name) void project.createGraph(name);
  }, [project]);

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
          const label = graphName(graph);
          const marks = [
            graph === MAIN_GRAPH ? '主图' : '',
            graph === project.active ? '当前' : '',
          ].filter(Boolean);
          return {
            label: marks.length > 0 ? `${label}（${marks.join('，')}）` : label,
            onSelect: () => void project.selectGraph(graph),
          };
        });
        graphItems.push({ label: '新建图…', onSelect: promptNewGraph });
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
        { label: '导出', onSelect: () => downloadDocument(root) },
        {
          label: '示例',
          onSelect: () => {},
          children: EXAMPLES.map((ex) => ({ label: ex.label, onSelect: () => void openExample(ex.folder) })),
        },
      );
      setMenu({ x: rect.left, y: rect.bottom + 4, items });
    },
    [root, openExample, project, promptNewGraph],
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
          <div className="title-bar">
            <div className="title-left">
              <button type="button" className="app-title" aria-haspopup="menu" onClick={openFileMenu}>
                work-graph
              </button>
              {project.path && (
                <span className="project-badge" title={project.path}>
                  {folderName(project.path)}
                </span>
              )}
              {project.error && (
                <span className="project-error-badge" title={project.error} onClick={project.clearError}>
                  {project.error}
                </span>
              )}
              <input ref={fileInput} type="file" accept=".json,.wg.json,application/json" hidden onChange={onImportFile} />
            </div>
            <div className="toolbar playback" role="group" aria-label="播放与重置">
              <button
                type="button"
                className={`play${activeRun?.status === 'paused' ? ' paused' : ''}`}
                onClick={() => {
                  if (activeRun) void togglePause();
                  else playMain();
                }}
                disabled={controlBusy || (!activeRun && pending.size > 0)}
                aria-busy={controlBusy || activeRun?.status === 'running'}
                aria-label={activeRun ? (activeRun.status === 'paused' ? '继续' : '暂停') : pending.size > 0 ? '运行中' : '播放'}
                title={activeRun ? (activeRun.status === 'paused' ? '继续' : '暂停') : pending.size > 0 ? '运行中' : '播放'}
              >
                {activeRun?.status === 'running' ? <PauseIcon /> : <PlayIcon />}
              </button>
              <button
                type="button"
                className="step"
                onClick={() => advanceMain('node')}
                disabled={controlBusy || stepEnded || (activeRun ? activeRun.status !== 'paused' : pending.size > 0)}
                aria-busy={controlBusy}
                aria-label="步进"
                title="步进"
              >
                <StepIcon />
              </button>
              <button
                type="button"
                className="layer"
                onClick={() => advanceMain('layer')}
                disabled={controlBusy || stepEnded || (activeRun ? activeRun.status !== 'paused' : pending.size > 0)}
                aria-busy={controlBusy}
                aria-label="按层步进"
                title="按层步进"
              >
                <LayerIcon />
              </button>
              <button type="button" className="reset" onClick={reset} aria-label="重置" title="重置">
                <ResetIcon />
              </button>
            </div>
          </div>
          <div className="shortcut-bar" role="toolbar" aria-label="快捷工具栏">
            <div className="toolbar edit" role="group" aria-label="放置工具">
              {toolButton(BOUNDARY_IN, '入口')}
              {toolButton(BOUNDARY_OUT, '出口')}
              {NODE_KINDS.filter((k) => k.palette).map((k) => toolButton(k.type, k.label))}
              {toolButton(NOTE, '注释')}
              {toolButton(GRAPH_REF, '子图')}
              {toolButton(CALC_TEST_INPUT, '测试输入')}
            </div>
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
          {trail.length > 0 && (
            <nav className="scope-trail" aria-label="集群路径">
              <button type="button" onClick={() => goTo([])}>
                顶层
              </button>
              {trail.map((step, i) => (
                <span key={step.id} className="scope-step">
                  <span aria-hidden="true">›</span>
                  <button type="button" onClick={() => goTo(at.slice(0, i + 1))} disabled={i === trail.length - 1}>
                    {step.label}
                  </button>
                </span>
              ))}
            </nav>
          )}
          <ProjectContext.Provider value={projectView}>
            <ReactFlow
              key={viewKey}
              nodes={flowNodes}
              edges={edges}
              nodeTypes={nodeTypes}
              edgeTypes={edgeTypes}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              isValidConnection={isValidConnection}
              connectionRadius={48}
              connectionLineType={ConnectionLineType.SmoothStep}
              onNodeDoubleClick={onNodeDoubleClick}
              onNodeContextMenu={(event, node) => openMenu(event, node.id)}
              onSelectionContextMenu={(event) => openMenu(event)}
              onPaneContextMenu={(event) => openMenu(event)}
              onPaneClick={onPaneClick}
              selectionOnDrag
              panOnDrag={[1, 2]}
              deleteKeyCode={['Delete']}
              defaultViewport={initialViewport ?? undefined}
              minZoom={0.25}
              maxZoom={2}
              fitView={initialViewport === null}
              onMove={(_, viewport) => {
                // Each graph file keeps its own view; a cluster is fitted each time it is opened.
                if (at.length === 0) saveViewport(viewKey, viewport);
              }}
            >
              <Background />
              <Controls>
                <ControlButton
                  title="按层排布：选中两个及以上节点时只排布选中的，否则排布全图"
                  aria-label="按层排布"
                  onClick={() => arrangeNodes('layered')}
                  disabled={doc.nodes.length < 2}
                >
                  <svg viewBox="0 0 12 12" aria-hidden="true">
                    <rect x="0" y="4.5" width="3" height="3" />
                    <rect x="4.5" y="1" width="3" height="3" />
                    <rect x="4.5" y="8" width="3" height="3" />
                    <rect x="9" y="4.5" width="3" height="3" />
                  </svg>
                </ControlButton>
                <ControlButton
                  title="网格排布：选中两个及以上节点时只排布选中的，否则排布全图"
                  aria-label="网格排布"
                  onClick={() => arrangeNodes('grid')}
                  disabled={doc.nodes.length < 2}
                >
                  <svg viewBox="0 0 12 12" aria-hidden="true">
                    <rect x="0" y="0" width="5" height="5" />
                    <rect x="7" y="0" width="5" height="5" />
                    <rect x="0" y="7" width="5" height="5" />
                    <rect x="7" y="7" width="5" height="5" />
                  </svg>
                </ControlButton>
              </Controls>
              <HoldTracker isCandidate={isHoldCandidate} latest={holdLatest} />
            </ReactFlow>
          </ProjectContext.Provider>
        </main>
        <footer className="file-panel" aria-label="图文件">
          {project.graphs.length > 0 ? (
            project.graphs.map((graph) => (
              <button
                key={graph}
                type="button"
                className="file-tab"
                aria-pressed={project.active === graph}
                title={graph}
                onClick={() => void project.selectGraph(graph)}
              >
                {graphName(graph)}
              </button>
            ))
          ) : (
            <button type="button" className="file-tab" disabled title={MAIN_GRAPH}>
              {graphName(MAIN_GRAPH)}
            </button>
          )}
        </footer>
        {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={closeMenu} />}
        {projectDialog && (
          <ProjectDialog
            initialPath={project.path}
            onBrowse={project.pick}
            onOpen={openProjectFolder}
            onClose={() => setProjectDialog(false)}
          />
        )}
        {codeNode && (
          <CodeDialog
            code={(codeNode.data as Partial<ExecData>).code ?? ''}
            output={shown.values[codeNode.id]}
            onChange={(code) => updateNode(codeNode.id, { code })}
            onClose={() => setCodeNodeId(null)}
          />
        )}
        {alertText !== null && <AlertDialog message={alertText} onClose={() => setAlertText(null)} />}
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
