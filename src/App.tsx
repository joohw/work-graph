import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type SetStateAction,
} from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';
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
import { AlertDialog, ConfirmDialog } from './AlertDialog';
import { ContextMenu, type MenuItem } from './ContextMenu';
import { HoldTracker } from './HoldTracker';
import type { HoldLatest } from './useHoldToReplace';
import { NoteDialog } from './NoteNode';
import {
  CALC_DELAY,
  CALC_TEST_INPUT,
  canConnect,
  hasNamedInputs,
  isOccupiedSingle,
  nextInputHandle,
  replaceInput,
  testBindingEdges,
  testEntries,
  type CalcValue,
  type ExecData,
  type RunResult,
} from './calc/calc';
import { dirtyBetween, type GraphTree } from '../engine/dirty';
import { kindOf, type KindSpec } from '../engine/registry';
import { keyOf, type GraphRecord } from '../engine/types';
import { kindsOf } from '../examples/kinds';
import {
  getRun,
  isRunEnded,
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
import { graphName } from './graph/name';
import { arrange } from './graph/arrange';
import { UndoStack, type EditOptions } from './graph/history';
import {
  docAt,
  groupDocument,
  localKeys,
  localRecord,
  nodePaths,
  scopeTrail,
  ungroupDocument,
  validScope,
  writeAt,
} from './graph/cluster';
import { EMPTY_DOCUMENT, type GraphDocument } from './graph/store';
import { EXAMPLES } from './examples';
import { HomePage } from './HomePage';
import { formatRoute, parseRoute, sameRoute, type AppRoute } from './route';
import {
  allNodesSettled,
  clearLastRun,
  filterDirtyResult,
  lastRunKey,
  loadLastRun,
  saveLastRun,
  toGraphRecord,
  type StoredRun,
} from './graph/lastRun';
import { loadViewport, saveViewport, viewportKey } from './graph/viewport';
import { LayerIcon, PauseIcon, PlayIcon, ResetIcon, StepIcon } from './PlaybackIcons';
import { copyNodes, pasteClipboard, type Clipboard } from './graph/clipboard';
import { nodeTypesFor } from './nodeTypes';
import { edgeTypes } from './edgeTypes';
import { examplePath } from './project/api';
import { ProjectDialog } from './project/ProjectDialog';
import { MAIN_GRAPH, useProject } from './project/useProject';
import { ProjectContext } from './project/context';
import { GRAPH_REF } from './graphRef';

// Play runs the graph from its own sources; test feeds its test inputs to its 入口 nodes.
type RunMode = 'play' | 'test';

const NO_IDS: ReadonlySet<string> = new Set<string>();

// Wires run at 0°, 45° and 90°, and may cross other nodes.
const WIRE_SHAPE = { type: 'routed' } as const;

// The data a new node starts with: its kind's default data.
function defaultDataOf(kinds: readonly KindSpec[], type: string): Record<string, unknown> {
  return structuredClone(kindOf(kinds, type)?.defaultData ?? {});
}

// The kinds the right-click menu adds to the canvas: every kind of the project except a cluster, which comes from grouping.
function addableOf(kinds: readonly KindSpec[]): KindSpec[] {
  return kinds.filter((k) => k.type !== CLUSTER);
}

// A node with a `code` field is edited in the code dialog, opened from the context menu.
function hasCode(data: Record<string, unknown>): boolean {
  return typeof data.code === 'string';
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

function Editor() {
  const [root, setRoot] = useState<GraphDocument>(EMPTY_DOCUMENT);
  // Undo history of the whole document. The ref is the document as last committed, so edits in one event see each other.
  const [history] = useState(() => new UndoStack<GraphDocument>());
  const rootRef = useRef(root);
  rootRef.current = root;
  // Clusters the canvas has opened, outermost first. Empty means the top graph.
  const [scope, setScope] = useState<string[]>([]);
  const [codeNodeId, setCodeNodeId] = useState<string | null>(null);
  const [noteNodeId, setNoteNodeId] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [route, setRoute] = useState<AppRoute>(() => parseRoute(window.location.pathname, window.location.search));
  const [routeBusy, setRouteBusy] = useState(false);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [projectDialog, setProjectDialog] = useState(false);
  const [alertText, setAlertText] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  // Base run for the open graph slot (`runStorageKey`). Unrelated edits mask only downstream dirty nodes, so undoing
  // restores their values without re-running.
  const [scopedBase, setScopedBase] = useState<{ key: string; stored: StoredRun | null } | null>(null);
  // Live results while a backend run is actively executing or paused; null once idle so `scopedBase` drives the view.
  const [liveRun, setLiveRun] = useState<{
    values: Record<string, CalcValue>;
    errors: Record<string, string>;
    failed: ReadonlySet<string>;
    durations: Record<string, number>;
  } | null>(null);
  const liveRunMetaRef = useRef<{
    id?: string;
    key: string;
    mode: RunMode;
    graph: GraphRecord;
    modules: Record<string, GraphRecord>;
    result?: RunResult;
  } | null>(null);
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
  // Copied nodes live in memory for this window. The pointer is the last position over the canvas, used as the paste anchor.
  const clipboard = useRef<Clipboard | null>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const { screenToFlowPosition, fitView, deleteElements } = useReactFlow();
  // Written by HoldTracker during a drag; read by the drop handler. A ref keeps the editor from re-rendering.
  const holdLatest = useRef<HoldLatest>({ targetId: null, ready: false });
  // The open graph: the top graph, or the inside of the clusters in the scope.
  const at = useMemo(() => validScope(root, scope), [root, scope]);
  const doc = useMemo(() => docAt(root, at), [root, at]);
  const currentRecord = useMemo(() => toGraphRecord(root), [root]);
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

  // Stops any active backend run without discarding the saved incremental baseline of the graph.
  const stopActiveRun = useCallback(() => {
    runSeq.current += 1;
    clearTimers();
    followRef.current?.close();
    followRef.current = null;
    const active = activeRunRef.current;
    if (active) void stopRun(active.id).catch(() => {});
    activeRunRef.current = null;
    liveRunMetaRef.current = null;
    setActiveRun(null);
    setLiveRun(null);
    setControlBusy(false);
    setStepEnded(false);
    setPending(NO_IDS);
    setCounting(NO_IDS);
    setExecuting(NO_IDS);
  }, [clearTimers]);

  // Project folder owned by the backend: autosaves the top graph and reloads it when it changes on disk.
  const project = useProject({ doc: root, setDoc: commitRoot, onDocumentReplaced: stopActiveRun });
  // Without an open project the default page is shown: header only, no canvas, and nothing to play.
  const hasProject = project.path !== null;
  // The node kinds the open project has: system + usecase + project-defined dynamic kinds.
  const kinds = useMemo(
    () => (project.kinds.length > 0 ? project.kinds : kindsOf(project.usecase)),
    [project.kinds, project.usecase],
  );
  const flowNodeTypes = useMemo(
    () => nodeTypesFor(project.usecase, kinds, project.customComponents),
    [project.usecase, kinds, project.customComponents],
  );
  const isHoldCandidate = useCallback((id: string) => isOccupiedSingle(kinds, doc.nodes, doc.edges, id), [kinds, doc]);
  const runStorageKey = useMemo(() => lastRunKey(project.path, project.active), [project.path, project.active]);
  const runStorageKeyRef = useRef(runStorageKey);
  runStorageKeyRef.current = runStorageKey;

  // Complete AST of the open graph and its project subgraphs, overlaying unsaved in-memory edits of the active file.
  const currentModules = useMemo<Record<string, GraphRecord>>(
    () => (project.path && project.active ? { ...project.modules, [project.active]: currentRecord } : project.modules),
    [project.path, project.active, project.modules, currentRecord],
  );
  const currentTree = useMemo<GraphTree>(
    () => ({ graph: currentRecord, modules: currentModules }),
    [currentRecord, currentModules],
  );

  const activeBase = useMemo<StoredRun | null>(
    () => (scopedBase?.key === runStorageKey ? scopedBase.stored : loadLastRun(runStorageKey)),
    [scopedBase, runStorageKey],
  );
  const activeBaseRef = useRef(activeBase);
  activeBaseRef.current = activeBase;

  const idleView = useMemo(
    () => (activeBase ? filterDirtyResult(activeBase, currentTree, kinds) : null),
    [activeBase, currentTree, kinds],
  );

  // If a compute-affecting edit happens while a run is executing or paused, stop that outdated snapshot and keep
  // whatever it had already settled as the new incremental baseline. Non-compute edits (drag, label, note, preview format)
  // leave the active run untouched.
  useEffect(() => {
    const live = liveRunMetaRef.current;
    if (!live) return;
    const editDirty = dirtyBetween({ graph: live.graph, modules: live.modules }, currentTree, kinds, live.mode);
    if (editDirty.nodes.size === 0 && editDirty.ports.size === 0) return;
    const partial: StoredRun | null =
      live.id && live.result
        ? {
            runId: live.id,
            mode: live.mode,
            graph: live.graph,
            modules: live.modules,
            at: Date.now(),
            result: live.result,
          }
        : null;
    const targetKey = live.key;
    stopActiveRun();
    if (partial) {
      saveLastRun(targetKey, partial);
      setScopedBase({ key: targetKey, stored: partial });
    }
  }, [currentTree, kinds, stopActiveRun]);

  const { open: openProjectByPath, close: closeProjectState } = project;
  const skipRouteLoadRef = useRef<string | null>(null);

  const navigate = useCallback((next: AppRoute) => {
    setRouteError(null);
    const targetUrl = formatRoute(next);
    const current = parseRoute(window.location.pathname, window.location.search);
    if (!sameRoute(current, next)) {
      window.history.pushState(null, '', targetUrl);
    }
    setRoute(next);
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setRouteError(null);
      setRoute(parseRoute(window.location.pathname, window.location.search));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const sync = async () => {
      if (route.kind === 'home') {
        setRouteBusy(false);
        await closeProjectState();
        return;
      }
      if (route.kind === 'project' && skipRouteLoadRef.current === route.path) {
        skipRouteLoadRef.current = null;
        return;
      }
      setRouteBusy(true);
      setRouteError(null);
      try {
        const targetPath =
          route.kind === 'example' ? (await examplePath(route.name)).path : route.path;
        if (cancelled) return;
        await openProjectByPath(targetPath, { keepActive: true });
      } catch (err) {
        if (cancelled) return;
        await closeProjectState();
        if (!cancelled) {
          setRouteError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) setRouteBusy(false);
      }
    };
    void sync();
    return () => {
      cancelled = true;
    };
  }, [route, openProjectByPath, closeProjectState]);

  // Switching the graph file closes its clusters and any open reset prompt.
  useEffect(() => {
    setScope([]);
    setConfirmReset(false);
  }, [project.active]);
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
      const opened = await openProjectByPath(path, { keepActive: true });
      const resolvedPath = opened.path ?? path;
      skipRouteLoadRef.current = resolvedPath;
      navigate({ kind: 'project', path: resolvedPath });
    },
    [openProjectByPath, navigate],
  );

  // The canvas follows the backend run as it executes: every node running now is busy, each node shows its result as soon
  // as it settles, and a paused run stays on the step it has reached. Clean settled upstream nodes from `baseRunId` stay
  // visible without flashing while only dirty or unsettled downstream nodes run.
  const run = useCallback(
    async (mode: RunMode, first?: StepUnit) => {
      clearTimers();
      const seq = ++runSeq.current;
      followRef.current?.close();
      followRef.current = null;
      const previous = activeRunRef.current;
      activeRunRef.current = null;
      setActiveRun(null);
      setControlBusy(false);
      setStepEnded(false);
      setCounting(NO_IDS);
      setExecuting(NO_IDS);

      const startGraph = structuredClone(currentRecord);
      const startModules = structuredClone(currentModules);
      const startTree: GraphTree = { graph: startGraph, modules: startModules };
      const storageKey = runStorageKeyRef.current;
      const candidateBase = activeBaseRef.current;
      const useIncremental =
        candidateBase !== null &&
        candidateBase.mode === mode &&
        Boolean(candidateBase.runId) &&
        (first === undefined || !allNodesSettled(candidateBase, startTree, kinds));
      const baseForRun = useIncremental ? candidateBase : null;
      const prefiltered = baseForRun ? filterDirtyResult(baseForRun, startTree, kinds) : null;

      const all = nodePaths(root);
      const executable = all.filter((p) => {
        const kind = kindOf(kinds, p.node.type);
        if (kind?.role === 'testInput') return mode === 'test' && !p.key.includes('/');
        return true;
      });
      setLiveRun({
        values: prefiltered ? prefiltered.values : {},
        errors: prefiltered ? prefiltered.errors : {},
        failed: prefiltered ? prefiltered.failed : NO_IDS,
        durations: prefiltered ? prefiltered.durations : {},
      });
      liveRunMetaRef.current = {
        key: storageKey,
        mode,
        graph: startGraph,
        modules: startModules,
      };
      setPending(
        new Set(
          executable
            .filter((p) => !(prefiltered && prefiltered.settled.has(p.key)))
            .map((p) => p.key),
        ),
      );

      if (previous) await stopRun(previous.id).catch(() => {});
      if (seq !== runSeq.current) return;

      let shown = '';
      const show = (progress: RunProgress) => {
        const text = JSON.stringify(progress);
        if (text === shown) return;
        shown = text;
        const settled = new Set(Object.keys(progress.result.timing));
        const running = new Set(progress.running);
        if (liveRunMetaRef.current && seq === runSeq.current) {
          liveRunMetaRef.current.result = progress.result;
        }
        setLiveRun({
          values: progress.result.values,
          errors: progress.result.errors,
          failed: new Set(progress.result.failed),
          durations: progress.result.durations ?? {},
        });
        setExecuting(running);
        setCounting(
          new Set(
            all
              .filter((p) => running.has(p.key) && (p.node.type === CALC_DELAY || p.node.type === GRAPH_REF))
              .map((p) => p.key),
          ),
        );
        setPending(new Set(executable.filter((p) => !settled.has(p.key)).map((p) => p.key)));
      };
      let progress: RunProgress;
      try {
        const started = await startRun(root, mode, first !== undefined, baseForRun?.runId, project.path);
        if (seq !== runSeq.current) {
          void stopRun(started.id).catch(() => {});
          return;
        }
        if (liveRunMetaRef.current) liveRunMetaRef.current.id = started.id;
        const track = (status: ActiveRunState['status']) => {
          const current = activeRunRef.current;
          if (current?.id !== started.id || current.status === status) return;
          activeRunRef.current = { id: started.id, status };
          setActiveRun(activeRunRef.current);
        };
        if (!isRunEnded(started.status)) {
          activeRunRef.current = { id: started.id, status: started.status === 'paused' ? 'paused' : 'running' };
          setActiveRun(activeRunRef.current);
        }
        if (first && !isRunEnded(started.status)) {
          try {
            const stepped = await (first === 'layer' ? stepLayer(started.id) : stepNode(started.id));
            if (seq !== runSeq.current) {
              void stopRun(started.id).catch(() => {});
              return;
            }
            track(stepped.status === 'paused' ? 'paused' : 'running');
          } catch (err) {
            const latest = await getRun(started.id).catch(() => null);
            if (!latest || !isRunEnded(latest.status)) throw err;
          }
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
          stopActiveRun();
          setAlertText(`计算失败：${err instanceof Error ? err.message : String(err)}`);
        }
        return;
      }
      if (seq !== runSeq.current) return;
      const stored: StoredRun = {
        runId: progress.run.id,
        mode,
        graph: startGraph,
        modules: startModules,
        at: Date.now(),
        result: progress.result,
      };
      saveLastRun(storageKey, stored);
      setScopedBase({ key: storageKey, stored });
      liveRunMetaRef.current = null;
      setLiveRun(null);
      setPending(NO_IDS);
      setExecuting(NO_IDS);
      setCounting(NO_IDS);
      if (first) setStepEnded(true);
    },
    [root, kinds, currentRecord, currentModules, clearTimers, stopActiveRun],
  );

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

  const effectiveValues = liveRun ? liveRun.values : (idleView?.values ?? {});
  const effectiveErrors = liveRun ? liveRun.errors : (idleView?.errors ?? {});
  const effectiveFailed = liveRun ? liveRun.failed : (idleView?.failed ?? NO_IDS);
  const effectiveDurations = liveRun ? liveRun.durations : (idleView?.durations ?? {});

  // Results and running state of the open graph, keyed by its own node ids.
  const shown = useMemo(
    () => ({
      values: localRecord(effectiveValues, at),
      errors: localRecord(effectiveErrors, at),
      durations: localRecord(effectiveDurations, at),
    }),
    [effectiveValues, effectiveErrors, effectiveDurations, at],
  );
  const trail = useMemo(() => scopeTrail(root, at), [root, at]);
  const busy = useMemo(() => new Set(localKeys([...counting, ...executing], at)), [counting, executing, at]);
  // Nodes that hold a valid settled result get a green border. Partially dirty multi-port blocks lose their green border.
  const ran = useMemo(() => {
    if (!liveRun) return new Set(localKeys(idleView?.settled ?? NO_IDS, at));
    const ids = new Set<string>();
    for (const key of Object.keys(shown.values)) {
      const localId = key.split(':')[0];
      const fullKey = keyOf(at, localId);
      if (!pending.has(fullKey) && !effectiveFailed.has(fullKey)) ids.add(localId);
    }
    return ids;
  }, [liveRun, idleView, shown.values, at, pending, effectiveFailed]);
  const failedShown = useMemo(() => new Set(localKeys(effectiveFailed, at)), [effectiveFailed, at]);
  const flowNodes = useMemo(
    () =>
      nodes.map((n) => {
        const classes = [
          n.className,
          ran.has(n.id) ? 'ran' : '',
          failedShown.has(n.id) ? 'failed' : '',
          busy.has(n.id) ? 'running' : '',
        ]
          .filter(Boolean)
          .join(' ');
        return classes ? { ...n, className: classes } : n;
      }),
    [nodes, ran, failedShown, busy],
  );
  const editNote = useCallback((id: string) => setNoteNodeId(id), []);
  const runTest = useCallback(() => void run('test'), [run]);
  const canRun = pending.size === 0;
  const calcContext = useMemo(
    () => ({
      projectPath: project.path,
      kinds,
      values: shown.values,
      errors: shown.errors,
      durations: shown.durations,
      editNote,
      running: busy,
      updateNode,
      entries,
      runTest,
      canRun,
    }),
    [project.path, kinds, shown, editNote, busy, updateNode, entries, runTest, canRun],
  );

  const hasRunState =
    activeRun !== null ||
    pending.size > 0 ||
    activeBase !== null ||
    (liveRun !== null &&
      (Object.keys(liveRun.values).length > 0 ||
        Object.keys(liveRun.errors).length > 0 ||
        liveRun.failed.size > 0));

  const requestReset = useCallback(() => {
    if (hasRunState) setConfirmReset(true);
  }, [hasRunState]);

  // Confirmed reset clears only calculated results and the incremental baseline, leaving node numbers and texts intact.
  const performReset = useCallback(() => {
    setConfirmReset(false);
    stopActiveRun();
    const key = runStorageKeyRef.current;
    clearLastRun(key);
    setScopedBase({ key, stored: null });
  }, [stopActiveRun]);

  // Returning home stops what this window was running and closes only this window's view.
  const goHome = useCallback(() => {
    navigate({ kind: 'home' });
  }, [navigate]);

  // Opening an example switches the window route to /examples/<folder>.
  const openExample = useCallback(
    (folder: string) => {
      navigate({ kind: 'example', name: folder });
    },
    [navigate],
  );

  // Adds one node of the given kind at a canvas point. Kinds are added from the right-click menu.
  const addNodeAt = useCallback(
    (kind: string, position: { x: number; y: number }) => {
      setDoc((d) => ({
        ...d,
        nodes: [
          ...d.nodes,
          {
            id: newId(kind),
            type: kind,
            position,
            sourcePosition: Position.Right,
            targetPosition: Position.Left,
            data: { ...defaultDataOf(kinds, kind) },
          },
        ],
      }));
    },
    [kinds, setDoc],
  );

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
        (d) => ({ ...d, nodes: applyNodeChanges(changes, d.nodes) }),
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
      if (canConnect(kinds, doc.nodes, doc.edges, connection)) {
        setDoc((d) => {
          const type = d.nodes.find((n) => n.id === connection.target)?.type;
          // A 子图 or cluster input names its 入口 in the handle, and a named input names its own; other inputs take the next free slot.
          const named = hasNamedInputs(kinds, type);
          const targetHandle = named ? connection.targetHandle : nextInputHandle(kinds, type, connection.target!, d.edges);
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
    [kinds, doc, setDoc],
  );

  // React Flow only fires onConnect for a drop it considers valid. An occupied single-input target is
  // therefore valid here, so the drop reaches onConnect; onConnect then replaces only if the ring is full.
  const isValidConnection = useCallback(
    (connection: { source: string; target: string; targetHandle?: string | null }) =>
      canConnect(kinds, doc.nodes, doc.edges, connection) ||
      (connection.source !== connection.target &&
        isOccupiedSingle(kinds, doc.nodes, doc.edges, connection.target)),
    [kinds, doc],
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

  // 按层排布: lays out the selected nodes, or every node of the open graph when fewer than two are selected.
  const arrangeNodes = useCallback(() => {
    const selected = doc.nodes.filter((n) => n.selected);
    const subset = selected.length > 1 ? selected : doc.nodes;
    const ids = new Set(subset.map((n) => n.id));
    const arranged = arrange(
      subset,
      doc.edges.filter((e) => ids.has(e.source) && ids.has(e.target)),
    );
    const positions = new Map(arranged.map((n) => [n.id, n.position] as const));
    setDoc((d) => ({
      ...d,
      nodes: d.nodes.map((n) => (positions.has(n.id) ? { ...n, position: positions.get(n.id)! } : n)),
    }));
  }, [doc, setDoc]);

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
      // A node with code puts its own action first, above the shared items.
      if (clicked && hasCode(clicked.data)) {
        const execId = clicked.id;
        items.push({ label: '编辑代码', onSelect: () => setCodeNodeId(execId) });
      }
      if (clicked) {
        const targetId = clicked.id;
        const hasNote = typeof (clicked.data as { note?: unknown }).note === 'string' && String((clicked.data as { note?: string }).note).trim() !== '';
        items.push({ label: hasNote ? '编辑注释' : '添加注释', onSelect: () => setNoteNodeId(targetId) });
      }
      const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      items.push({
        label: '添加节点',
        onSelect: () => {},
        children: addableOf(kinds).map((k) => ({ label: k.label, onSelect: () => addNodeAt(k.type, position) })),
      });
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
      setMenu({ x: event.clientX, y: event.clientY, items });
    },
    [kinds, doc, setDoc, cluster, uncluster, copyNodeList, paste, history, undo, redo, cut, selectAll, screenToFlowPosition, addNodeAt],
  );

  const closeMenu = useCallback(() => setMenu(null), []);

  // The dialog follows the live document; it closes by itself if the node is deleted.
  const codeNode = codeNodeId ? doc.nodes.find((n) => n.id === codeNodeId && hasCode(n.data)) : undefined;
  const noteNode = noteNodeId ? doc.nodes.find((n) => n.id === noteNodeId) : undefined;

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

  // The app has its own right-click menu, so the browser's is suppressed everywhere except in fields
  // that keep copy and paste. Menus rendered in a portal are outside the app tree, hence the document.
  useEffect(() => {
    const onContextMenu = (event: MouseEvent) => {
      if (!isEditableTarget(event.target)) event.preventDefault();
    };
    document.addEventListener('contextmenu', onContextMenu);
    return () => document.removeEventListener('contextmenu', onContextMenu);
  }, []);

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

  // The title opens the file menu, below the title, reusing the context menu.
  const openFileMenu = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      const items: MenuItem[] = [
        { label: '打开项目文件夹…', onSelect: () => setProjectDialog(true) },
      ];
      if (hasProject) {
        items.push({ label: '返回主页', onSelect: goHome });
      }
      items.push({
        label: '示例',
        onSelect: () => {},
        children: EXAMPLES.map((ex) => ({ label: ex.label, onSelect: () => openExample(ex.folder) })),
      });
      setMenu({ x: rect.left, y: rect.bottom + 4, items });
    },
    [openExample, goHome, hasProject],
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
            </div>
            <div className="toolbar playback" role="group" aria-label="播放与重置">
              <button
                type="button"
                className={`play${activeRun?.status === 'paused' ? ' paused' : ''}`}
                onClick={() => {
                  if (activeRun) void togglePause();
                  else playMain();
                }}
                disabled={!hasProject || controlBusy || (!activeRun && pending.size > 0)}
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
                disabled={!hasProject || controlBusy || stepEnded || (activeRun ? activeRun.status !== 'paused' : pending.size > 0)}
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
                disabled={!hasProject || controlBusy || stepEnded || (activeRun ? activeRun.status !== 'paused' : pending.size > 0)}
                aria-busy={controlBusy}
                aria-label="按层步进"
                title="按层步进"
              >
                <LayerIcon />
              </button>
              <button
                type="button"
                className="reset"
                onClick={requestReset}
                disabled={!hasProject || !hasRunState}
                aria-label="重置"
                title="重置计算结果"
              >
                <ResetIcon />
              </button>
            </div>
          </div>
          <nav className="file-panel" aria-label="图文件">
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
          </nav>
        </header>
        {!hasProject && (
          <HomePage
            loading={routeBusy}
            error={routeError ?? project.error}
            onOpenFolder={() => setProjectDialog(true)}
            onOpenExample={openExample}
            onClearError={() => {
              setRouteError(null);
              project.clearError();
            }}
          />
        )}
        {hasProject && (
          <main
            className="canvas"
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
                nodeTypes={flowNodeTypes}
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
                <Controls position="top-right" orientation="horizontal">
                  <ControlButton
                    title="按层排布：选中两个及以上节点时只排布选中的，否则排布全图"
                    aria-label="按层排布"
                    onClick={arrangeNodes}
                    disabled={doc.nodes.length < 2}
                  >
                    <svg viewBox="0 0 12 12" aria-hidden="true">
                      <rect x="0" y="4.5" width="3" height="3" />
                      <rect x="4.5" y="1" width="3" height="3" />
                      <rect x="4.5" y="8" width="3" height="3" />
                      <rect x="9" y="4.5" width="3" height="3" />
                    </svg>
                  </ControlButton>
                </Controls>
                <HoldTracker isCandidate={isHoldCandidate} latest={holdLatest} />
              </ReactFlow>
            </ProjectContext.Provider>
          </main>
        )}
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
        {noteNode && (
          <NoteDialog
            title={
              typeof (noteNode.data as { label?: unknown }).label === 'string' &&
              (noteNode.data as { label: string }).label.trim()
                ? (noteNode.data as { label: string }).label.trim()
                : (kindOf(kinds, noteNode.type)?.label ?? noteNode.type ?? noteNode.id)
            }
            note={typeof (noteNode.data as { note?: unknown }).note === 'string' ? (noteNode.data as { note: string }).note : ''}
            onSave={(note) => updateNode(noteNode.id, { note })}
            onClose={() => setNoteNodeId(null)}
          />
        )}
        {alertText !== null && <AlertDialog message={alertText} onClose={() => setAlertText(null)} />}
        {confirmReset && (
          <ConfirmDialog
            message={
              activeRun
                ? '当前运行尚未结束，重置将停止运行并清空全部计算结果（下次运行将重新计算全部节点，节点中的数值与文本保持不变）。确定重置吗？'
                : '重置将清空当前计算结果与增量缓存（下次运行将重新计算全部节点，节点中的数值与文本保持不变）。确定重置吗？'
            }
            confirmLabel="清空结果"
            cancelLabel="取消"
            onConfirm={performReset}
            onCancel={() => setConfirmReset(false)}
          />
        )}
      </div>
    </CalcContext.Provider>
  );
}

export function App() {
  return (
    <Tooltip.Provider delayDuration={120}>
      <ReactFlowProvider>
        <Editor />
      </ReactFlowProvider>
    </Tooltip.Provider>
  );
}
