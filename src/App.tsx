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
import { type MenuItem } from './ContextMenu';
import { HoldTracker } from './HoldTracker';
import type { HoldLatest } from './useHoldToReplace';
import {
  CALC_DELAY,
  CALC_TEST_INPUT,
  PREVIEW,
  canConnect,
  hasNamedInputs,
  isOccupiedSingle,
  nextInputHandle,
  replaceInput,
  testBindingEdges,
  testEntries,
  type CalcValue,
  type RunResult,
} from './calc/calc';
import { dirtyBetween, type GraphTree } from '../engine/dirty';
import { kindOf, type KindSpec } from '../engine/registry';
import { keyOf, type GraphRecord } from '../engine/types';
import { kindsOf } from '../examples/kinds';
import {
  clearProjectResults,
  getRun,
  getRunDetail,
  getRunResult,
  isRunEnded,
  listRunsState,
  pauseRun,
  resumeRun,
  startRun,
  stepLayer,
  stepNode,
  stopRun,
  type PersistentRun,
  type RunDetail,
  type RunProgress,
} from './calc/api';
import { followRun, type RunFollow } from './calc/follow';
import { CalcContext } from './calc/context';
import { newId } from '../engine/document';
import { CLUSTER } from './graph/boundary';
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
import { EMPTY_DOCUMENT, readDocument, type GraphDocument } from './graph/store';
import { applyLayout, readLayout, serializeLayout } from './graph/layoutFile';
import { clampNodeHeight, type HeightResizableNode } from './graph/nodeHeight';
import { EXAMPLES } from './examples';
import { HomePage } from './HomePage';
import { formatRoute, parseRoute, projectRouteKey, sameRoute, withoutRunRoute, withRunRoute, type AppRoute } from './route';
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
import { copyNodes, pasteClipboard, type Clipboard } from './graph/clipboard';
import { nodeTypesFor } from './nodeTypes';
import { edgeTypes } from './edgeTypes';
import {
  createProject,
  deleteManagedProject,
  examplePath,
  listGlobalSecrets,
  listProjects,
  type ProjectMeta,
} from './project/api';
import { getClientId } from './project/client';
import { MAIN_GRAPH, projectTargetKey, useProject, type ProjectRunSseEvent } from './project/useProject';
import { ProjectContext } from './project/context';
import { GRAPH_REF } from './graphRef';
import { LOCALES, useI18n } from './i18n';
import { CanvasBanners } from './app/CanvasBanners';
import { buildCanvasMenuItems } from './app/canvasContextMenu';
import { EditorDialogs } from './app/EditorDialogs';
import { EditorHeader } from './app/EditorHeader';
import {
  NO_IDS,
  WIRE_SHAPE,
  defaultDataOf,
  folderName,
  hasCode,
  isEditableTarget,
  runMatchesGraph,
  sameLevel,
  type ActiveRunState,
  type MenuState,
  type PointerLike,
  type RunMode,
  type StepUnit,
} from './app/editorUtils';

function Editor() {
  const { t, locale, setLocale } = useI18n();
  const [root, setRoot] = useState<GraphDocument>(EMPTY_DOCUMENT);
  // Undo history of the whole document. The ref is the document as last committed, so edits in one event see each other.
  const [history] = useState(() => new UndoStack<GraphDocument>());
  const rootRef = useRef(root);
  rootRef.current = root;
  // Clusters the canvas has opened, outermost first. Empty means the top graph.
  const [scope, setScope] = useState<string[]>([]);
  const [codeNodeId, setCodeNodeId] = useState<string | null>(null);
  const [noteNodeId, setNoteNodeId] = useState<string | null>(null);
  const [previewNodeId, setPreviewNodeId] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [route, setRoute] = useState<AppRoute>(() => parseRoute(window.location.pathname, window.location.search));
  const routeRef = useRef(route);
  routeRef.current = route;
  const routeProjectKey = useMemo(() => projectRouteKey(route), [route]);
  const routeRunId = route.kind === 'home' ? undefined : route.runId;
  const [routeBusy, setRouteBusy] = useState(false);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [projectsList, setProjectsList] = useState<ProjectMeta[]>([]);
  const [recentProjects, setRecentProjects] = useState<ProjectMeta[]>([]);
  const [createDialog, setCreateDialog] = useState<{ initialTemplate?: string; initialName?: string } | null>(null);
  const [secretsOpen, setSecretsOpen] = useState(false);
  const [globalSecretsOpen, setGlobalSecretsOpen] = useState(false);
  const [globalSecretKeys, setGlobalSecretKeys] = useState<string[]>([]);
  const [renameDialogOpen, setRenameDialogOpen] = useState(false);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [topologyUnlocked, setTopologyUnlocked] = useState(false);
  const [projectRuns, setProjectRuns] = useState<PersistentRun[]>([]);
  const [inspectedRun, setInspectedRun] = useState<{
    run: RunDetail;
    doc: GraphDocument;
    result: RunResult;
    error?: string;
  } | null>(null);
  const inspectedRunRef = useRef(inspectedRun);
  inspectedRunRef.current = inspectedRun;
  const [alertText, setAlertText] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const restoredKeyRef = useRef<string | null>(null);
  const userStoppedRef = useRef(false);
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
  // When inspecting a historical run snapshot, render that run's graph while keeping current node positions.
  const displayRoot = inspectedRun ? inspectedRun.doc : root;
  const at = useMemo(() => validScope(displayRoot, scope), [displayRoot, scope]);
  const doc = useMemo(() => docAt(displayRoot, at), [displayRoot, at]);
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
        ...(at.length === 0 ? testBindingEdges(displayRoot.nodes) : []).map((e) => ({ ...e, ...WIRE_SHAPE })),
      ],
    };
  }, [doc, displayRoot.nodes, counting, at]);
  const heightOverrides = useMemo(() => {
    const overrides: Record<string, number> = {};
    for (const node of nodes) {
      const height = (node as typeof node & HeightResizableNode).heightOverride;
      if (typeof height === 'number' && Number.isFinite(height)) overrides[node.id] = height;
    }
    return overrides;
  }, [nodes]);

  const clearTimers = useCallback(() => {
    for (const t of timers.current) window.clearTimeout(t);
    timers.current = [];
  }, []);

  // Local detach clears UI/SSE run tracking without aborting a backend run started by the active host.
  const detachActiveRun = useCallback(() => {
    runSeq.current += 1;
    clearTimers();
    followRef.current?.close();
    followRef.current = null;
    userStoppedRef.current = false;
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

  // Stops any active backend run without discarding the saved incremental baseline of the graph.
  const stopActiveRun = useCallback(() => {
    const active = activeRunRef.current;
    detachActiveRun();
    if (active && !isLeaseReadOnlyRef.current) {
      userStoppedRef.current = true;
      void stopRun(active.id, projectIdRef.current).catch(() => {});
    }
  }, [detachActiveRun]);

  const handleDocumentReplaced = useCallback(
    (opts?: { remote?: boolean }) => {
      setInspectedRun(null);
      if (opts?.remote) {
        if (!activeRunRef.current) detachActiveRun();
        return;
      }
      if (isLeaseReadOnlyRef.current) detachActiveRun();
      else stopActiveRun();
    },
    [detachActiveRun, stopActiveRun],
  );

  const onRemoteRunRef = useRef<(event: ProjectRunSseEvent) => void>(() => {});

  // Project workspace owned by the backend: autosaves the active graph and reloads it when it changes on the backend.
  const project = useProject({
    doc: root,
    setDoc: commitRoot,
    onDocumentReplaced: handleDocumentReplaced,
    onRemoteRunEvent: (event) => onRemoteRunRef.current(event),
  });
  const managedId = project.target?.kind === 'managed' ? project.target.id : null;
  const projectIdRef = useRef<string | null>(managedId);
  projectIdRef.current = managedId;
  const isLeaseReadOnly = project.isLeaseReadOnly;
  const isLeaseReadOnlyRef = useRef(isLeaseReadOnly);
  isLeaseReadOnlyRef.current = isLeaseReadOnly;
  const storageProjectKey = useMemo(() => projectTargetKey(project.target), [project.target]);
  // Without an open project the home console is shown: no canvas, and nothing to play.
  const hasProject = project.target !== null;
  const readOnly = project.readOnly;
  const effectiveReadOnly = readOnly || isLeaseReadOnly || inspectedRun !== null;
  const topologyReadOnly = effectiveReadOnly || !topologyUnlocked;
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
  const runStorageKey = useMemo(() => lastRunKey(storageProjectKey, project.active), [storageProjectKey, project.active]);
  const runStorageKeyRef = useRef(runStorageKey);
  runStorageKeyRef.current = runStorageKey;

  // Complete AST of the open graph and its project subgraphs, overlaying unsaved in-memory edits of the active file.
  const currentModules = useMemo<Record<string, GraphRecord>>(
    () => (project.target && project.active ? { ...project.modules, [project.active]: currentRecord } : project.modules),
    [project.target, project.active, project.modules, currentRecord],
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

  const { open: openProjectByPath, openManaged: openProjectById, close: closeProjectState } = project;
  const skipRouteLoadRef = useRef<string | null>(null);

  const refreshProjectsList = useCallback(async () => {
    try {
      const res = await listProjects();
      setProjectsList(res.projects);
      setRecentProjects(res.recent);
    } catch {
      // Keep existing list if backend is temporarily unreachable.
    }
  }, []);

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
    const currentRoute = routeRef.current;
    const sync = async () => {
      if (currentRoute.kind === 'home') {
        setRouteBusy(false);
        setSecretsOpen(false);
        setRenameDialogOpen(false);
        await closeProjectState();
        if (!cancelled) await refreshProjectsList();
        return;
      }
      if (currentRoute.kind === 'managed' && skipRouteLoadRef.current === `managed:${currentRoute.id}`) {
        skipRouteLoadRef.current = null;
        return;
      }
      if (currentRoute.kind === 'project' && skipRouteLoadRef.current === `path:${currentRoute.path}`) {
        skipRouteLoadRef.current = null;
        return;
      }
      setRouteBusy(true);
      setRouteError(null);
      setSecretsOpen(false);
      setRenameDialogOpen(false);
      try {
        if (currentRoute.kind === 'managed') {
          await openProjectById(currentRoute.id, { keepActive: true });
        } else {
          const targetPath =
            currentRoute.kind === 'example' ? (await examplePath(currentRoute.name)).path : currentRoute.path;
          if (cancelled) return;
          await openProjectByPath(targetPath, { keepActive: true });
        }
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
  }, [routeProjectKey, openProjectById, openProjectByPath, closeProjectState, refreshProjectsList]);

  // Switching between graph files closes open clusters, reset prompts, and clears any historical inspection route.
  const prevActiveGraphRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevActiveGraphRef.current;
    prevActiveGraphRef.current = project.active;
    setScope([]);
    setConfirmReset(false);
    setPreviewNodeId(null);
    if (prev !== null && prev !== project.active) {
      setInspectedRun(null);
      const current = routeRef.current;
      if (current.kind !== 'home' && current.runId) {
        navigate(withoutRunRoute(current));
      }
    }
  }, [project.active, navigate]);
  // Switching to a read-only view or switching projects closes editors and resets manual structure editing lock.
  useEffect(() => {
    setTopologyUnlocked(false);
  }, [storageProjectKey]);
  useEffect(() => {
    if (!effectiveReadOnly) return;
    setCodeNodeId(null);
    setNoteNodeId(null);
    setMenu(null);
    setTopologyUnlocked(false);
  }, [effectiveReadOnly]);
  useEffect(() => {
    if (!topologyReadOnly) return;
    setCodeNodeId(null);
    setMenu(null);
  }, [topologyReadOnly]);
  useEffect(() => {
    if (isLeaseReadOnly) {
      setSecretsOpen(false);
      setRenameDialogOpen(false);
      setConfirmReset(false);
    }
  }, [isLeaseReadOnly]);

  const refreshGlobalSecrets = useCallback(async () => {
    try {
      const res = await listGlobalSecrets();
      setGlobalSecretKeys(res.keys);
    } catch {
      // Keep last known keys if backend is temporarily unreachable.
    }
  }, []);

  useEffect(() => {
    void refreshGlobalSecrets();
  }, [refreshGlobalSecrets]);

  useEffect(() => {
    if (globalSecretsOpen) void refreshGlobalSecrets();
  }, [globalSecretsOpen, refreshGlobalSecrets]);
  const projectView = useMemo(
    () => ({
      graphs: project.graphs,
      active: project.active,
      interfaces: project.interfaces,
      openGraph: (graphPath: string) => void project.selectGraph(graphPath),
    }),
    [project.graphs, project.active, project.interfaces, project.selectGraph],
  );
  // The entry graph is the pinned first tab: it stays in front no matter how the graph list is ordered or scrolled.
  const graphTabs = useMemo(
    () => [MAIN_GRAPH, ...project.graphs.filter((graph) => graph !== MAIN_GRAPH)],
    [project.graphs],
  );
  const viewKey = useMemo(() => viewportKey(storageProjectKey, project.active), [storageProjectKey, project.active]);
  const initialViewport = useMemo(() => loadViewport(viewKey), [viewKey]);
  const openManagedProject = useCallback(
    (id: string) => {
      navigate({ kind: 'managed', id });
    },
    [navigate],
  );
  const handleCreateProject = useCallback(
    async (input: { id?: string; name: string; template?: string }) => {
      const res = await createProject(input);
      await openProjectById(res.project.id, { keepActive: true });
      skipRouteLoadRef.current = `managed:${res.project.id}`;
      navigate({ kind: 'managed', id: res.project.id });
    },
    [openProjectById, navigate],
  );
  const handleDeleteProject = useCallback(
    async (id: string) => {
      await deleteManagedProject(id);
      await refreshProjectsList();
    },
    [refreshProjectsList],
  );

  const refreshProjectRuns = useCallback(async () => {
    const target = project.target;
    if (!target) {
      setProjectRuns([]);
      return;
    }
    try {
      const { runs } = await listRunsState(target);
      setProjectRuns(runs);
    } catch {
      // Ignore transient network errors when listing runs.
    }
  }, [project.target]);

  // Follows an active backend run via SSE and persists its settled result as the graph's incremental baseline.
  const followBackendRun = useCallback(
    async (
      runId: string,
      mode: RunMode,
      startGraph: GraphRecord,
      startModules: Record<string, GraphRecord>,
      storageKey: string,
      seq: number,
      runProjectId: string | null,
      all: ReturnType<typeof nodePaths>,
      executable: ReturnType<typeof nodePaths>,
      initialStatus: PersistentRun['status'],
      first?: StepUnit,
    ) => {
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

      const track = (status: ActiveRunState['status']) => {
        const current = activeRunRef.current;
        if (current?.id !== runId || current.status === status) return;
        activeRunRef.current = { id: runId, status };
        setActiveRun(activeRunRef.current);
      };

      if (!isRunEnded(initialStatus)) {
        activeRunRef.current = { id: runId, status: initialStatus === 'paused' ? 'paused' : 'running' };
        setActiveRun(activeRunRef.current);
      }

      if (first && !isRunEnded(initialStatus)) {
        try {
          const stepped = await (first === 'layer'
            ? stepLayer(runId, runProjectId)
            : stepNode(runId, runProjectId));
          if (seq !== runSeq.current) {
            void stopRun(runId, runProjectId).catch(() => {});
            return;
          }
          track(stepped.status === 'paused' ? 'paused' : 'running');
        } catch (err) {
          const latest = await getRun(runId, runProjectId).catch(() => null);
          if (!latest || !isRunEnded(latest.status)) throw err;
        }
      }

      const follow = followRun(
        runId,
        (next) => {
          if (seq !== runSeq.current) return;
          show(next);
          track(next.run.status === 'paused' ? 'paused' : 'running');
        },
        runProjectId,
      );
      followRef.current = follow;
      const settled = await follow.done;
      if (followRef.current === follow) followRef.current = null;
      if (!settled || seq !== runSeq.current) {
        if (seq !== runSeq.current && first !== undefined) void stopRun(runId, runProjectId).catch(() => {});
        return;
      }

      const stoppedByUser = userStoppedRef.current;
      userStoppedRef.current = false;
      activeRunRef.current = null;
      setActiveRun(null);
      setControlBusy(false);

      if (settled.error && !(stoppedByUser && settled.run.status === 'stopped')) {
        throw new Error(settled.error);
      }

      const hasSettledResult =
        Object.keys(settled.result.timing).length > 0 || Object.keys(settled.result.errors).length > 0;
      if (hasSettledResult) {
        const stored: StoredRun = {
          runId: settled.run.id,
          mode,
          graph: startGraph,
          modules: startModules,
          at: Date.now(),
          result: settled.result,
        };
        saveLastRun(storageKey, stored);
        setScopedBase({ key: storageKey, stored });
      }
      liveRunMetaRef.current = null;
      setLiveRun(null);
      setPending(NO_IDS);
      setExecuting(NO_IDS);
      setCounting(NO_IDS);
      if (first) setStepEnded(true);
      void refreshProjectRuns();
    },
    [refreshProjectRuns],
  );

  // The canvas follows the backend run as it executes: every node running now is busy, each node shows its result as soon
  // as it settles, and a paused run stays on the step it has reached. Clean settled upstream nodes from `baseRunId` stay
  // visible without flashing while only dirty or unsettled downstream nodes run.
  const run = useCallback(
    async (mode: RunMode, first?: StepUnit) => {
      clearTimers();
      setInspectedRun(null);
      const current = routeRef.current;
      if (current.kind !== 'home' && current.runId) {
        navigate(withoutRunRoute(current));
      }
      userStoppedRef.current = false;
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

      if (previous) await stopRun(previous.id, projectIdRef.current).catch(() => {});
      if (seq !== runSeq.current) return;

      const runProjectId = projectIdRef.current;
      try {
        const started = await startRun(
          root,
          mode,
          first !== undefined,
          baseForRun?.runId,
          project.target,
          project.active,
        );
        if (seq !== runSeq.current) {
          void stopRun(started.id, runProjectId).catch(() => {});
          return;
        }
        if (liveRunMetaRef.current) liveRunMetaRef.current.id = started.id;
        void refreshProjectRuns();
        await followBackendRun(
          started.id,
          mode,
          startGraph,
          startModules,
          storageKey,
          seq,
          runProjectId,
          all,
          executable,
          started.status,
          first,
        );
      } catch (err) {
        if (seq === runSeq.current) {
          stopActiveRun();
          setAlertText(t('app.calcFailed', { message: err instanceof Error ? err.message : String(err) }));
        }
      }
    },
    [
      root,
      kinds,
      currentRecord,
      currentModules,
      project.target,
      project.active,
      clearTimers,
      stopActiveRun,
      followBackendRun,
      refreshProjectRuns,
      navigate,
      t,
    ],
  );

  const stopCurrentRun = useCallback(async () => {
    const current = activeRunRef.current;
    if (!current || controlBusy) return;
    userStoppedRef.current = true;
    setControlBusy(true);
    try {
      await stopRun(current.id, projectIdRef.current);
    } catch (err) {
      userStoppedRef.current = false;
      setAlertText(t('app.calcFailed', { message: err instanceof Error ? err.message : String(err) }));
    } finally {
      setControlBusy(false);
    }
  }, [controlBusy, t]);

  const inspectHistoricalRun = useCallback(
    async (summary: PersistentRun) => {
      const runProjectId = projectIdRef.current;
      if (!isRunEnded(summary.status)) {
        setInspectedRun(null);
        const current = routeRef.current;
        if (current.kind !== 'home' && current.runId) navigate(withoutRunRoute(current));
        const startGraph = structuredClone(currentRecord);
        const startModules = structuredClone(currentModules);
        const all = nodePaths(root);
        const executable = all.filter((p) => {
          const kind = kindOf(kinds, p.node.type);
          if (kind?.role === 'testInput') return summary.mode === 'test' && !p.key.includes('/');
          return true;
        });
        const seq = ++runSeq.current;
        followRef.current?.close();
        followRef.current = null;
        liveRunMetaRef.current = {
          id: summary.id,
          key: runStorageKeyRef.current,
          mode: summary.mode,
          graph: startGraph,
          modules: startModules,
        };
        setPending(new Set(executable.map((p) => p.key)));
        try {
          await followBackendRun(
            summary.id,
            summary.mode,
            startGraph,
            startModules,
            runStorageKeyRef.current,
            seq,
            runProjectId,
            all,
            executable,
            summary.status,
          );
        } catch (err) {
          if (seq === runSeq.current) {
            stopActiveRun();
            setAlertText(t('app.calcFailed', { message: err instanceof Error ? err.message : String(err) }));
          }
        }
        return;
      }

      try {
        const [detail, progress] = await Promise.all([
          getRunDetail(summary.id, runProjectId),
          getRunResult(summary.id, runProjectId),
        ]);
        const layout = readLayout(serializeLayout(rootRef.current));
        const snapshotDoc = applyLayout(
          readDocument({ format: 'work-graph', version: 1, nodes: detail.graph.nodes, edges: detail.graph.edges }),
          layout,
        );
        setScope([]);
        setInspectedRun({
          run: detail,
          doc: snapshotDoc,
          result: progress.result,
          ...(progress.error ? { error: progress.error } : {}),
        });
        navigate(withRunRoute(routeRef.current, summary.id));
      } catch (err) {
        setAlertText(t('app.calcFailed', { message: err instanceof Error ? err.message : String(err) }));
      }
    },
    [currentRecord, currentModules, root, kinds, followBackendRun, stopActiveRun, navigate, t],
  );

  // Syncs URL `/runs/:runId` with `inspectedRun` (including direct URL loads and browser Back/Forward).
  useEffect(() => {
    if (!hasProject || !project.active) return;
    if (!routeRunId) {
      if (inspectedRunRef.current !== null) {
        setScope([]);
        setInspectedRun(null);
      }
      return;
    }
    if (inspectedRunRef.current?.run.id === routeRunId) return;
    let cancelled = false;
    const runProjectId = projectIdRef.current;
    void Promise.all([getRunDetail(routeRunId, runProjectId), getRunResult(routeRunId, runProjectId)])
      .then(([detail, progress]) => {
        if (cancelled) return;
        if (!isRunEnded(detail.status)) {
          navigate(withoutRunRoute(routeRef.current));
          return;
        }
        const layout = readLayout(serializeLayout(rootRef.current));
        const snapshotDoc = applyLayout(
          readDocument({ format: 'work-graph', version: 1, nodes: detail.graph.nodes, edges: detail.graph.edges }),
          layout,
        );
        setScope([]);
        setInspectedRun({
          run: detail,
          doc: snapshotDoc,
          result: progress.result,
          ...(progress.error ? { error: progress.error } : {}),
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setAlertText(t('app.calcFailed', { message: err instanceof Error ? err.message : String(err) }));
        navigate(withoutRunRoute(routeRef.current));
      });
    return () => {
      cancelled = true;
    };
  }, [hasProject, project.active, routeRunId, navigate, t]);

  // When opening a project or switching graphs, load backend run history and auto-attach/restore the latest run for the active graph.
  useEffect(() => {
    if (!project.target || !project.active) {
      setProjectRuns([]);
      restoredKeyRef.current = null;
      return;
    }
    const target = project.target;
    const activeGraph = project.active;
    const storageKey = runStorageKey;
    const runProjectId = target.kind === 'managed' ? target.id : null;
    let cancelled = false;

    const syncRuns = async () => {
      let runs: PersistentRun[];
      let clearedGraphs: Record<string, number>;
      try {
        const res = await listRunsState(target);
        runs = res.runs;
        clearedGraphs = res.clearedGraphs;
      } catch {
        return;
      }
      if (cancelled) return;
      setProjectRuns(runs);

      if (restoredKeyRef.current === storageKey) return;
      restoredKeyRef.current = storageKey;

      if (activeRunRef.current || liveRunMetaRef.current) return;

      const matching = runs.filter((r) => runMatchesGraph(r, activeGraph));
      const live = matching.find((r) => !isRunEnded(r.status));
      if (live) {
        const startGraph = structuredClone(toGraphRecord(rootRef.current));
        const startModules = structuredClone(project.modules);
        const all = nodePaths(rootRef.current);
        const executable = all.filter((p) => {
          const kind = kindOf(kinds, p.node.type);
          if (kind?.role === 'testInput') return live.mode === 'test' && !p.key.includes('/');
          return true;
        });
        const seq = ++runSeq.current;
        liveRunMetaRef.current = {
          id: live.id,
          key: storageKey,
          mode: live.mode,
          graph: startGraph,
          modules: startModules,
        };
        setPending(new Set(executable.map((p) => p.key)));
        try {
          await followBackendRun(
            live.id,
            live.mode,
            startGraph,
            startModules,
            storageKey,
            seq,
            runProjectId,
            all,
            executable,
            live.status,
          );
        } catch {
          if (!cancelled && seq === runSeq.current) stopActiveRun();
        }
        return;
      }

      if (clearedGraphs[activeGraph] !== undefined) {
        clearLastRun(storageKey);
        setScopedBase({ key: storageKey, stored: null });
        return;
      }

      const latestEnded = matching.find((r) => isRunEnded(r.status));
      if (!latestEnded || activeBaseRef.current?.runId === latestEnded.id) return;
      try {
        const [detail, progress] = await Promise.all([
          getRunDetail(latestEnded.id, runProjectId),
          getRunResult(latestEnded.id, runProjectId),
        ]);
        if (cancelled || runStorageKeyRef.current !== storageKey) return;
        const hasSettled =
          Object.keys(progress.result.timing).length > 0 || Object.keys(progress.result.errors).length > 0;
        if (!hasSettled) return;
        const stored: StoredRun = {
          runId: detail.id,
          mode: detail.mode,
          graph: detail.graph,
          modules: detail.modules ?? {},
          at: detail.endedAt ?? detail.createdAt ?? Date.now(),
          result: progress.result,
        };
        saveLastRun(storageKey, stored);
        setScopedBase({ key: storageKey, stored });
      } catch {
        // Ignore if run detail could not be restored.
      }
    };

    void syncRuns();
    return () => {
      cancelled = true;
    };
  }, [project.target, project.active, project.modules, runStorageKey, kinds, followBackendRun, stopActiveRun]);

  // When the active host starts a run or clears results on the backend, viewers sync automatically.
  useEffect(() => {
    onRemoteRunRef.current = (event: ProjectRunSseEvent) => {
      if (event.type === 'runs.cleared') {
        const targetGraph = event.graphPath || MAIN_GRAPH;
        const clearedKey = lastRunKey(storageProjectKey, targetGraph);
        clearLastRun(clearedKey);
        if (targetGraph === (project.active ?? MAIN_GRAPH)) {
          if (!activeRunRef.current) detachActiveRun();
          setScopedBase({ key: clearedKey, stored: null });
        }
        return;
      }
      const remoteRun = event.run;
      void refreshProjectRuns();
      if (!isLeaseReadOnlyRef.current) return;
      if (activeRunRef.current?.id === remoteRun.id) return;
      if (!runMatchesGraph(remoteRun, project.active)) return;
      setInspectedRun(null);
      const startGraph = structuredClone(currentRecord);
      const startModules = structuredClone(currentModules);
      const all = nodePaths(rootRef.current);
      const executable = all.filter((p) => {
        const kind = kindOf(kinds, p.node.type);
        if (kind?.role === 'testInput') return remoteRun.mode === 'test' && !p.key.includes('/');
        return true;
      });
      const seq = ++runSeq.current;
      followRef.current?.close();
      followRef.current = null;
      liveRunMetaRef.current = {
        id: remoteRun.id,
        key: runStorageKeyRef.current,
        mode: remoteRun.mode,
        graph: startGraph,
        modules: startModules,
      };
      setPending(new Set(executable.map((p) => p.key)));
      void followBackendRun(
        remoteRun.id,
        remoteRun.mode,
        startGraph,
        startModules,
        runStorageKeyRef.current,
        seq,
        projectIdRef.current,
        all,
        executable,
        remoteRun.status,
      ).catch(() => {
        if (seq === runSeq.current) detachActiveRun();
      });
    };
  }, [
    project.active,
    storageProjectKey,
    currentRecord,
    currentModules,
    kinds,
    followBackendRun,
    detachActiveRun,
    refreshProjectRuns,
  ]);

  // Pause/resume the persistent backend run through the play button while a run is active.
  const togglePause = useCallback(async () => {
    if (isLeaseReadOnlyRef.current) return;
    const current = activeRunRef.current;
    if (!current || controlBusy) return;
    setControlBusy(true);
    try {
      const updated =
        current.status === 'running'
          ? await pauseRun(current.id, projectIdRef.current)
          : await resumeRun(current.id, projectIdRef.current);
      if (activeRunRef.current?.id !== current.id) return;
      const next: ActiveRunState = { id: current.id, status: updated.status === 'paused' ? 'paused' : 'running' };
      activeRunRef.current = next;
      setActiveRun(next);
    } catch (err) {
      setAlertText(t('app.pauseResumeFailed', { message: err instanceof Error ? err.message : String(err) }));
    } finally {
      setControlBusy(false);
    }
  }, [controlBusy, t]);

  useEffect(() => clearTimers, [clearTimers]);

  // The play button always runs the project's main graph. Playing from another graph switches to main first,
  // then runs once main is the active document.
  const pendingPlay = useRef(false);
  const playMain = useCallback(() => {
    if (isLeaseReadOnlyRef.current) return;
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
      if (!isLeaseReadOnlyRef.current) void run('play');
    }
  }, [project.active, run]);

  // Step and layer advance the paused run. With no run, they start one that holds before its first node and takes that step.
  const advance = useCallback(
    async (unit: StepUnit) => {
      if (isLeaseReadOnlyRef.current) return;
      const current = activeRunRef.current;
      if (!current) {
        if (!stepEnded) void run('play', unit);
        return;
      }
      if (current.status !== 'paused' || controlBusy) return;
      setControlBusy(true);
      try {
        const updated = unit === 'layer'
        ? await stepLayer(current.id, projectIdRef.current)
        : await stepNode(current.id, projectIdRef.current);
        if (activeRunRef.current?.id !== current.id) return;
        const next: ActiveRunState = { id: current.id, status: updated.status === 'paused' ? 'paused' : 'running' };
        activeRunRef.current = next;
        setActiveRun(next);
      } catch (err) {
        setAlertText(t('app.stepFailed', { message: err instanceof Error ? err.message : String(err) }));
      } finally {
        setControlBusy(false);
      }
    },
    [run, stepEnded, controlBusy, t],
  );

  // Like play, stepping works on the project's main graph.
  const pendingAdvance = useRef<StepUnit | null>(null);
  const advanceMain = useCallback(
    (unit: StepUnit) => {
      if (isLeaseReadOnlyRef.current) return;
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
  // Entries carry the kind label, so they are rebuilt when the language changes.
  const entries = useMemo(() => testEntries(displayRoot.nodes), [displayRoot.nodes, locale]);

  // Typing in a field sends one change per key: consecutive changes to one node are one undo step.
  const updateNode = useCallback(
    (id: string, patch: Record<string, unknown>) => {
      if (effectiveReadOnly) return;
      setDoc(
        (d) => ({
          ...d,
          nodes: d.nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)),
        }),
        { merge: `data:${id}` },
      );
    },
    [setDoc, effectiveReadOnly],
  );

  // Height drags are layout-only edits. Frames of one drag merge under one undo key until the pointer is released.
  const heightDragKey = useRef<string | null>(null);
  const heightDragCount = useRef(0);
  const setNodeHeight = useCallback(
    (id: string, height: number | undefined, dragging: boolean) => {
      if (effectiveReadOnly) return;
      let merge: string | undefined;
      if (dragging) {
        if (heightDragKey.current === null) heightDragKey.current = `height-${++heightDragCount.current}`;
        merge = heightDragKey.current;
      } else {
        merge = heightDragKey.current ?? undefined;
        heightDragKey.current = null;
      }
      setDoc(
        (d) => ({
          ...d,
          nodes: d.nodes.map((node) => {
            if (node.id !== id) return node;
            const { heightOverride: _old, ...rest } = node as typeof node & HeightResizableNode;
            if (height === undefined) return rest as typeof node;
            return { ...rest, heightOverride: clampNodeHeight(height) } as typeof node;
          }),
        }),
        merge !== undefined ? { merge } : undefined,
      );
    },
    [setDoc, effectiveReadOnly],
  );

  const effectiveValues = inspectedRun
    ? inspectedRun.result.values
    : liveRun
      ? liveRun.values
      : (idleView?.values ?? {});
  const effectiveErrors = inspectedRun
    ? inspectedRun.result.errors
    : liveRun
      ? liveRun.errors
      : (idleView?.errors ?? {});
  const inspectedFailed = useMemo(
    () => (inspectedRun ? new Set(inspectedRun.result.failed) : NO_IDS),
    [inspectedRun],
  );
  const effectiveFailed = inspectedRun ? inspectedFailed : liveRun ? liveRun.failed : (idleView?.failed ?? NO_IDS);
  const effectiveDurations = inspectedRun
    ? (inspectedRun.result.durations ?? {})
    : liveRun
      ? liveRun.durations
      : (idleView?.durations ?? {});

  // Results and running state of the open graph, keyed by its own node ids.
  const shown = useMemo(
    () => ({
      values: localRecord(effectiveValues, at),
      errors: localRecord(effectiveErrors, at),
      durations: localRecord(effectiveDurations, at),
    }),
    [effectiveValues, effectiveErrors, effectiveDurations, at],
  );
  const trail = useMemo(() => scopeTrail(displayRoot, at), [displayRoot, at]);
  const busy = useMemo(
    () => (inspectedRun ? NO_IDS : new Set(localKeys([...counting, ...executing], at))),
    [inspectedRun, counting, executing, at],
  );
  // Nodes that hold a valid settled result get a green border. Partially dirty multi-port blocks lose their green border.
  const ran = useMemo(() => {
    if (inspectedRun) {
      const ids = new Set<string>();
      for (const key of Object.keys(inspectedRun.result.timing ?? {})) {
        const localId = localKeys([key], at)[0];
        if (localId && !inspectedFailed.has(key)) ids.add(localId);
      }
      return ids;
    }
    if (!liveRun) return new Set(localKeys(idleView?.settled ?? NO_IDS, at));
    const ids = new Set<string>();
    for (const key of Object.keys(shown.values)) {
      const localId = key.split(':')[0];
      const fullKey = keyOf(at, localId);
      if (!pending.has(fullKey) && !effectiveFailed.has(fullKey)) ids.add(localId);
    }
    return ids;
  }, [inspectedRun, inspectedFailed, liveRun, idleView, shown.values, at, pending, effectiveFailed]);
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
  const editNote = useCallback(
    (id: string) => {
      if (!effectiveReadOnly) setNoteNodeId(id);
    },
    [effectiveReadOnly],
  );
  const openPreview = useCallback((id: string) => setPreviewNodeId(id), []);
  const runTest = useCallback(() => {
    if (!isLeaseReadOnlyRef.current) void run('test');
  }, [run]);
  const canRun = !isLeaseReadOnly && pending.size === 0;
  const calcContext = useMemo(
    () => ({
      projectPath: project.path,
      kinds,
      readOnly: effectiveReadOnly,
      values: shown.values,
      errors: shown.errors,
      durations: shown.durations,
      editNote,
      openPreview,
      running: busy,
      updateNode,
      heightOverrides,
      setNodeHeight,
      entries,
      runTest,
      canRun,
    }),
    [
      project.path,
      kinds,
      effectiveReadOnly,
      shown,
      editNote,
      openPreview,
      busy,
      updateNode,
      heightOverrides,
      setNodeHeight,
      entries,
      runTest,
      canRun,
    ],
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
    if (!isLeaseReadOnlyRef.current && hasRunState) setConfirmReset(true);
  }, [hasRunState]);

  // Confirmed reset clears only calculated results and the incremental baseline, leaving node numbers and texts intact.
  const performReset = useCallback(() => {
    setConfirmReset(false);
    if (isLeaseReadOnlyRef.current) return;
    stopActiveRun();
    const key = runStorageKeyRef.current;
    clearLastRun(key);
    setScopedBase({ key, stored: null });
    if (project.target) {
      void clearProjectResults(project.target, project.active).catch(() => {});
    }
  }, [stopActiveRun, project.target, project.active]);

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
      if (topologyReadOnly) return;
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
    [kinds, setDoc, topologyReadOnly],
  );

  // One drag is one undo step: its frames share a merge key until the node is let go.
  const dragKey = useRef<string | null>(null);
  const dragCount = useRef(0);
  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      if (inspectedRun) return;
      // When topology is locked or read-only, keep selection & measurement changes while blocking node moves/deletes.
      const nextChanges = topologyReadOnly
        ? changes.filter((c) => c.type === 'select' || c.type === 'dimensions')
        : changes;
      if (nextChanges.length === 0) return;
      let merge: string | undefined;
      if (nextChanges.some((c) => c.type === 'position')) {
        const dragging = nextChanges.some((c) => c.type === 'position' && c.dragging);
        if (dragging && dragKey.current === null) dragKey.current = `drag-${++dragCount.current}`;
        merge = dragKey.current ?? undefined;
        if (!dragging) dragKey.current = null;
      }
      setDoc(
        (d) => ({ ...d, nodes: applyNodeChanges(nextChanges, d.nodes) }),
        topologyReadOnly || nextChanges.every((c) => c.type === 'select' || c.type === 'dimensions')
          ? { track: 'skip' }
          : { merge },
      );
    },
    [setDoc, topologyReadOnly, inspectedRun],
  );

  // Wires added or removed are edits; selecting a wire is not.
  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      if (inspectedRun) return;
      const nextChanges = topologyReadOnly ? changes.filter((c) => c.type === 'select') : changes;
      if (nextChanges.length === 0) return;
      setDoc(
        (d) => ({ ...d, edges: applyEdgeChanges(nextChanges, d.edges) }),
        topologyReadOnly || nextChanges.every((c) => c.type === 'select') ? { track: 'skip' } : undefined,
      );
    },
    [setDoc, topologyReadOnly, inspectedRun],
  );

  // A normal connection is added. Dropping on an occupied single-input node replaces its input,
  // but only if the ring was held full. Otherwise the drop is ignored.
  const onConnect = useCallback(
    (connection: Connection) => {
      if (topologyReadOnly) return;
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
    [kinds, doc, setDoc, topologyReadOnly],
  );

  // React Flow only fires onConnect for a drop it considers valid. An occupied single-input target is
  // therefore valid here, so the drop reaches onConnect; onConnect then replaces only if the ring is full.
  const isValidConnection = useCallback(
    (connection: { source: string; target: string; targetHandle?: string | null }) =>
      !topologyReadOnly &&
      (canConnect(kinds, doc.nodes, doc.edges, connection) ||
        (connection.source !== connection.target &&
          isOccupiedSingle(kinds, doc.nodes, doc.edges, connection.target))),
    [kinds, doc, topologyReadOnly],
  );
  // 打组: wrap the selected nodes into one cluster. Nothing happens when the selection cannot be grouped.
  const cluster = useCallback(() => {
    if (topologyReadOnly) return;
    const edit = groupDocument(doc, doc.nodes.filter((n) => n.selected).map((n) => n.id), 'Cluster');
    if (edit.ok) setDoc(edit.doc);
  }, [doc, setDoc, topologyReadOnly]);

  // 拆散: dissolve the selected clusters. Their inside moves back into this graph.
  const uncluster = useCallback(() => {
    if (topologyReadOnly) return;
    let next = doc;
    for (const n of doc.nodes) {
      if (!n.selected || n.type !== CLUSTER) continue;
      const edit = ungroupDocument(next, n.id);
      if (!edit.ok) return;
      next = edit.doc;
    }
    setDoc(next);
  }, [doc, setDoc, topologyReadOnly]);

  // 按层排布: lays out the selected nodes (avoiding unselected ones), or every node of the open graph when fewer than two are selected.
  const arrangeNodes = useCallback(() => {
    if (topologyReadOnly) return;
    const selected = doc.nodes.filter((n) => n.selected);
    const subset = selected.length > 1 ? selected : doc.nodes;
    const ids = new Set(subset.map((n) => n.id));
    const fixed = selected.length > 1 ? doc.nodes.filter((n) => !ids.has(n.id)) : [];
    const arranged = arrange(
      subset,
      doc.edges.filter((e) => ids.has(e.source) && ids.has(e.target)),
      fixed,
    );
    const positions = new Map(arranged.map((n) => [n.id, n.position] as const));
    setDoc((d) => ({
      ...d,
      nodes: d.nodes.map((n) => (positions.has(n.id) ? { ...n, position: positions.get(n.id)! } : n)),
    }));
  }, [doc, setDoc, topologyReadOnly]);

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
    if (topologyReadOnly) return;
    const clip = clipboard.current;
    if (!clip) return;
    const anchor = pointer.current ? screenToFlowPosition(pointer.current) : undefined;
    const next = pasteClipboard(clip, anchor);
    setDoc((d) => ({
      ...d,
      nodes: [...d.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)), ...next.nodes],
      edges: [...d.edges, ...next.edges],
    }));
  }, [setDoc, screenToFlowPosition, topologyReadOnly]);

  // 撤销 and 重做 step through the document history. Undo can bring back a moved node's place, a deleted node, or a loaded graph.
  const undo = useCallback(() => {
    if (topologyReadOnly) return;
    const previous = history.undo(rootRef.current);
    if (!previous) return;
    rootRef.current = previous;
    setRoot(previous);
  }, [history, setRoot, topologyReadOnly]);

  const redo = useCallback(() => {
    if (topologyReadOnly) return;
    const next = history.redo(rootRef.current);
    if (!next) return;
    rootRef.current = next;
    setRoot(next);
  }, [history, setRoot, topologyReadOnly]);

  // 剪切: copies the nodes, then deletes them the way the Delete key does, with their wires.
  const cut = useCallback(
    (nodes: Node[]) => {
      if (topologyReadOnly) return;
      if (nodes.length === 0) return;
      copyNodeList(nodes);
      void deleteElements({ nodes });
    },
    [copyNodeList, deleteElements, topologyReadOnly],
  );

  // 全选: selects every node and wire of the open graph. Selection is not an edit.
  const selectAll = useCallback(() => {
    if (inspectedRun) return;
    setDoc(
      (d) => ({
        ...d,
        nodes: d.nodes.map((n) => (n.selected ? n : { ...n, selected: true })),
        edges: d.edges.map((e) => (e.selected ? e : { ...e, selected: true })),
      }),
      { track: 'skip' },
    );
  }, [setDoc, inspectedRun]);

  // Right-click menu for the canvas, a node, or a selection. A node that is not yet selected becomes the selection.
  const openMenu = useCallback(
    (event: PointerLike, clickedId?: string) => {
      event.preventDefault();
      const clicked = clickedId ? doc.nodes.find((n) => n.id === clickedId) : undefined;
      const replaceSelection = !inspectedRun && clicked !== undefined && !clicked.selected;
      if (replaceSelection) {
        setDoc((d) => ({ ...d, nodes: d.nodes.map((n) => ({ ...n, selected: n.id === clickedId })) }), { track: 'skip' });
      }
      const selected = replaceSelection ? [clicked] : doc.nodes.filter((n) => n.selected);
      const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      const items = buildCanvasMenuItems({
        clicked,
        selected,
        totalNodes: doc.nodes.length,
        position,
        topologyReadOnly,
        effectiveReadOnly,
        kinds,
        locale,
        canUndo: history.canUndo,
        canRedo: history.canRedo,
        hasClipboard: Boolean(clipboard.current),
        t,
        onEditCode: setCodeNodeId,
        onEditNote: setNoteNodeId,
        onAddNode: addNodeAt,
        onCluster: cluster,
        onUncluster: uncluster,
        onUndo: undo,
        onRedo: redo,
        onCut: cut,
        onCopy: copyNodeList,
        onPaste: paste,
        onSelectAll: selectAll,
      });
      setMenu({ x: event.clientX, y: event.clientY, items });
    },
    [kinds, doc, setDoc, cluster, uncluster, copyNodeList, paste, history, undo, redo, cut, selectAll, screenToFlowPosition, addNodeAt, locale, t, effectiveReadOnly, topologyReadOnly, inspectedRun],
  );

  const closeMenu = useCallback(() => setMenu(null), []);

  // The dialog follows the live document; it closes by itself if the node is deleted.
  const codeNode = codeNodeId ? doc.nodes.find((n) => n.id === codeNodeId && hasCode(n.data)) : undefined;
  const noteNode = noteNodeId ? doc.nodes.find((n) => n.id === noteNodeId) : undefined;
  const previewNode = previewNodeId ? doc.nodes.find((n) => n.id === previewNodeId && n.type === PREVIEW) : undefined;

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

  // The title opens the app-level menu, below the title, reusing the context menu.
  const openFileMenu = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      const items: MenuItem[] = [
        { label: t('menu.newProject'), onSelect: () => setCreateDialog({}) },
        {
          label: t('menu.globalSecrets'),
          hint: globalSecretKeys.length > 0 ? String(globalSecretKeys.length) : undefined,
          onSelect: () => setGlobalSecretsOpen(true),
        },
      ];
      if (hasProject) {
        items.push({ label: t('menu.home'), onSelect: goHome });
      }
      items.push({
        label: t('menu.examples'),
        onSelect: () => {},
        children: EXAMPLES.map((ex) => ({ label: ex.label, onSelect: () => openExample(ex.folder) })),
      });
      items.push({
        label: t('app.language'),
        onSelect: () => {},
        children: LOCALES.map((entry) => ({
          label: entry.label,
          checked: locale === entry.value,
          onSelect: () => setLocale(entry.value),
        })),
      });
      setMenu({ x: rect.left, y: rect.bottom + 4, items });
    },
    [globalSecretKeys.length, openExample, goHome, hasProject, locale, setLocale, t],
  );

  const projectDisplayName = project.meta?.name ?? (project.path ? folderName(project.path) : null);
  const projectDisplayTitle = project.meta ? `/projects/${project.meta.id}` : (project.path ?? undefined);
  const myClientId = getClientId();
  const pendingLeaseRequest = project.lease?.pendingRequest ?? null;
  const isMyPendingRequest = pendingLeaseRequest?.clientId === myClientId;
  const leaseHolderLabel = project.lease?.holder?.label ?? t('lease.unknownHost');

  const invalidateCachedRun = useCallback(() => {
    const storageKey = runStorageKeyRef.current;
    clearLastRun(storageKey);
    setScopedBase({ key: storageKey, stored: null });
    if (project.target && !readOnly && !isLeaseReadOnly) {
      void clearProjectResults(project.target, project.active).catch(() => {});
    }
  }, [project.target, project.active, readOnly, isLeaseReadOnly]);

  return (
    <CalcContext.Provider value={calcContext}>
      <div className="app">
        <EditorHeader
          hasProject={hasProject}
          managedId={managedId}
          route={route}
          projectDisplayName={projectDisplayName}
          projectDisplayTitle={projectDisplayTitle}
          projectError={project.error}
          clearProjectError={project.clearError}
          secretCount={project.secretKeys.length}
          isLeaseReadOnly={isLeaseReadOnly}
          hasInspectedRun={inspectedRun !== null}
          topologyUnlocked={topologyUnlocked}
          setTopologyUnlocked={setTopologyUnlocked}
          mcpOpen={mcpOpen}
          onOpenMcp={() => setMcpOpen(true)}
          onOpenFileMenu={openFileMenu}
          onOpenSecrets={() => setSecretsOpen(true)}
          onOpenRename={() => setRenameDialogOpen(true)}
          onOpenCreate={setCreateDialog}
          onGoHome={goHome}
          graphTabs={graphTabs}
          availableGraphs={project.graphs}
          activeGraph={project.active}
          onSelectGraph={(graph) => void project.selectGraph(graph)}
        />
        {!hasProject && (
          <HomePage
            loading={routeBusy}
            projects={projectsList}
            recentProjects={recentProjects}
            error={routeError ?? project.error}
            onNewProject={(template, defaultName) =>
              setCreateDialog({ initialTemplate: template, initialName: defaultName })
            }
            onOpenProject={openManagedProject}
            onDeleteProject={handleDeleteProject}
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
            <CanvasBanners
              hasInspectedRun={inspectedRun !== null}
              inspectedRunId={inspectedRun?.run.id ?? null}
              onExitInspectedRun={() => {
                setScope([]);
                setInspectedRun(null);
                if (route.kind !== 'home' && route.runId) {
                  navigate(withoutRunRoute(route));
                }
              }}
              trail={trail}
              at={at}
              onGoTo={goTo}
              readOnly={readOnly}
              isLeaseReadOnly={isLeaseReadOnly}
              effectiveReadOnly={effectiveReadOnly}
              topologyUnlocked={topologyUnlocked}
              onToggleTopology={() => setTopologyUnlocked((v) => !v)}
              onLockTopology={() => setTopologyUnlocked(false)}
              route={route}
              routeRunId={routeRunId}
              leaseHolderLabel={leaseHolderLabel}
              requestingEdit={project.requestingEdit}
              isMyPendingRequest={isMyPendingRequest}
              pendingRequestLabel={pendingLeaseRequest?.label}
              leaseNotice={project.leaseNotice}
              onForkExample={(template, name) => setCreateDialog({ initialTemplate: template, initialName: name })}
              onRequestEdit={() => void project.requestEdit()}
              onClearLeaseNotice={project.clearLeaseNotice}
              activeRun={activeRun}
              controlBusy={controlBusy}
              pendingCount={pending.size}
              hasRunState={hasRunState}
              stepEnded={stepEnded}
              onTogglePause={() => void togglePause()}
              onPlayMain={playMain}
              onAdvanceMain={advanceMain}
              onStopCurrentRun={() => void stopCurrentRun()}
              onRequestReset={requestReset}
              projectRuns={projectRuns}
              onRefreshRuns={() => void refreshProjectRuns()}
              onInspectRun={(item) => void inspectHistoricalRun(item)}
            />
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
                nodesDraggable={!topologyReadOnly}
                nodesConnectable={!topologyReadOnly}
                edgesReconnectable={!topologyReadOnly}
                selectionOnDrag
                panOnDrag={[1, 2]}
                deleteKeyCode={topologyReadOnly ? null : ['Delete']}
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
                    title={t('app.arrangeTitle')}
                    aria-label={t('app.arrange')}
                    onClick={arrangeNodes}
                    disabled={topologyReadOnly || doc.nodes.length < 2}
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
        <EditorDialogs
          menu={menu}
          onCloseMenu={closeMenu}
          createDialog={createDialog}
          onCreateProject={handleCreateProject}
          onCloseCreateDialog={() => setCreateDialog(null)}
          globalSecretsOpen={globalSecretsOpen}
          globalSecretKeys={globalSecretKeys}
          onGlobalSecretKeysChange={setGlobalSecretKeys}
          onCloseGlobalSecrets={() => setGlobalSecretsOpen(false)}
          secretsOpen={secretsOpen}
          managedId={managedId}
          isLeaseReadOnly={isLeaseReadOnly}
          projectDisplayName={projectDisplayName}
          projectSecretKeys={project.secretKeys}
          onSetProjectSecret={project.setSecret}
          onDeleteProjectSecret={project.removeSecret}
          onCloseSecrets={() => setSecretsOpen(false)}
          onInvalidateCachedRun={invalidateCachedRun}
          renameDialogOpen={renameDialogOpen}
          onRenameProject={project.renameProject}
          onCloseRenameDialog={() => setRenameDialogOpen(false)}
          mcpOpen={mcpOpen}
          onCloseMcp={() => setMcpOpen(false)}
          isLeaseHolder={project.isLeaseHolder}
          pendingLeaseRequest={pendingLeaseRequest}
          myClientId={myClientId}
          onRespondLease={(requesterId, accept) => void project.respondLeaseRequest(requesterId, accept)}
          codeNode={codeNode}
          noteNode={noteNode}
          previewNode={previewNode}
          topologyReadOnly={topologyReadOnly}
          effectiveReadOnly={effectiveReadOnly}
          kinds={kinds}
          shownValues={shown.values}
          onUpdateNode={updateNode}
          onCloseCodeNode={() => setCodeNodeId(null)}
          onCloseNoteNode={() => setNoteNodeId(null)}
          onClosePreviewNode={() => setPreviewNodeId(null)}
          alertText={alertText}
          onCloseAlert={() => setAlertText(null)}
          confirmReset={confirmReset}
          activeRun={activeRun}
          onPerformReset={performReset}
          onCancelReset={() => setConfirmReset(false)}
        />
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
