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
import { ContextMenu, type MenuItem } from './ContextMenu';
import { HoldTracker } from './HoldTracker';
import type { HoldLatest } from './useHoldToReplace';
import { NOTE } from './NoteNode';
import { CALC_DELAY, CALC_EXEC, CALC_TEST_INPUT, NODE_KINDS, canConnect, hasNamedInputs, isOccupiedSingle, kindOf, nextInputHandle, replaceInput, testBindingEdges, testEntries, type CalcValue, type ExecData, type RunResult } from './calc/calc';
import { runGraph, testGraph } from './calc/api';
import { CalcContext } from './calc/context';
import { newId } from '../engine/document';
import { BOUNDARY_IN, BOUNDARY_OUT, CLUSTER } from './graph/boundary';
import { arrange, keepApart, type ArrangeKind } from './graph/arrange';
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
import { copyNodes, pasteClipboard, type Clipboard } from './graph/clipboard';
import { nodeTypes } from './nodeTypes';
import { examplePath } from './project/api';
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

// One stepped run: the backend's full answer, revealed one top-level node per click.
interface StepSession {
  signature: string;
  result: RunResult;
  order: string[];
  cursor: number;
}

// One layer-stepped run: each click reveals every node of the next structural layer.
interface LayerSession {
  signature: string;
  result: RunResult;
  layers: string[][];
  cursor: number;
}

// Whether a result key belongs to a node: its own value, one of its ports, or a node inside it.
function isUnder(key: string, id: string): boolean {
  return key === id || key.startsWith(`${id}/`) || key.startsWith(`${id}:`);
}

// Whether a result key belongs to any node of a layer (or something inside one of them).
function isUnderAny(key: string, ids: readonly string[]): boolean {
  return ids.some((id) => isUnder(key, id));
}

// Structural layers of a graph: nodes with no inputs first, then nodes whose predecessors are all placed.
function stepLayers(nodes: Node[], edges: readonly { source: string; target: string }[]): string[][] {
  const ids = new Set(nodes.map((n) => n.id));
  const pending = new Map<string, number>();
  const after = new Map<string, string[]>();
  for (const n of nodes) {
    pending.set(n.id, 0);
    after.set(n.id, []);
  }
  for (const e of edges) {
    if (!ids.has(e.source) || !ids.has(e.target)) continue;
    pending.set(e.target, (pending.get(e.target) ?? 0) + 1);
    after.get(e.source)?.push(e.target);
  }
  let ready = nodes.filter((n) => pending.get(n.id) === 0).map((n) => n.id);
  const layers: string[][] = [];
  while (ready.length > 0) {
    const current = [...ready].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    layers.push(current);
    ready = [];
    for (const id of current) {
      for (const next of after.get(id) ?? []) {
        const left = (pending.get(next) ?? 0) - 1;
        pending.set(next, left);
        if (left === 0) ready.push(next);
      }
    }
  }
  return layers;
}

// Top-level node order used by a run: rank (longest path from a source), then id.
function stepOrder(nodes: Node[], edges: readonly { source: string; target: string }[]): string[] {
  const ids = new Set(nodes.map((n) => n.id));
  const pending = new Map<string, number>();
  const after = new Map<string, string[]>();
  const rank = new Map<string, number>();
  for (const n of nodes) {
    pending.set(n.id, 0);
    after.set(n.id, []);
    rank.set(n.id, 0);
  }
  for (const e of edges) {
    if (!ids.has(e.source) || !ids.has(e.target)) continue;
    pending.set(e.target, (pending.get(e.target) ?? 0) + 1);
    after.get(e.source)?.push(e.target);
  }
  const ready = nodes.filter((n) => pending.get(n.id) === 0).map((n) => n.id);
  const order: string[] = [];
  while (ready.length > 0) {
    ready.sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0) || (a < b ? -1 : a > b ? 1 : 0));
    const id = ready.shift() as string;
    order.push(id);
    for (const next of after.get(id) ?? []) {
      rank.set(next, Math.max(rank.get(next) ?? 0, (rank.get(id) ?? 0) + 1));
      const left = (pending.get(next) ?? 0) - 1;
      pending.set(next, left);
      if (left === 0) ready.push(next);
    }
  }
  return order;
}

// Typing in a field keeps its own copy and paste.
function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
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
  // Clusters the canvas has opened, outermost first. Empty means the top graph.
  const [scope, setScope] = useState<string[]>([]);
  const [codeNodeId, setCodeNodeId] = useState<string | null>(null);
  // Palette tool armed for placement: the next canvas click places one node of this kind.
  const [tool, setTool] = useState<PaletteKind | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [projectDialog, setProjectDialog] = useState(false);
  // Calculated outputs stay empty until the user explicitly runs the graph once.
  const [values, setValues] = useState<Record<string, CalcValue>>({});
  // Errors from the last run, shown on the failing nodes.
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Nodes that failed on their own computation in the last run.
  const [failed, setFailed] = useState<ReadonlySet<string>>(NO_IDS);
  // Nodes whose result has not been revealed yet in the current run.
  const [pending, setPending] = useState<ReadonlySet<string>>(NO_IDS);
  // Delay nodes counting down their wait right now.
  const [counting, setCounting] = useState<ReadonlySet<string>>(NO_IDS);
  // Exec nodes whose code is running on the backend.
  const [executing, setExecuting] = useState<ReadonlySet<string>>(NO_IDS);
  // Stepping reveals one node result at a time from a single backend run.
  const stepRun = useRef<StepSession | null>(null);
  const [stepBusy, setStepBusy] = useState(false);
  const [stepDone, setStepDone] = useState(false);
  // Layer stepping reveals one structural layer of nodes per click and stops on the first failure.
  const layerRun = useRef<LayerSession | null>(null);
  const [layerBusy, setLayerBusy] = useState(false);
  const [layerDone, setLayerDone] = useState(false);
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
  // The open graph: the top graph, or the inside of the clusters in the scope.
  const at = useMemo(() => validScope(root, scope), [root, scope]);
  const doc = useMemo(() => docAt(root, at), [root, at]);
  // Content of the document, ignoring canvas-only updates such as measured node sizes and selection.
  const rootSignature = useMemo(() => JSON.stringify(serializeDocument(root)), [root]);
  // Edits act on the open graph; the top graph is written back around it, so the document stays one tree.
  const setDoc = useCallback(
    (update: SetStateAction<GraphDocument>) =>
      setRoot((current) => {
        const inside = validScope(current, at);
        const edited = typeof update === 'function' ? update(docAt(current, inside)) : update;
        return writeAt(current, inside, edited);
      }),
    [setRoot, at],
  );
  const isHoldCandidate = useCallback((id: string) => isOccupiedSingle(doc.nodes, doc.edges, id), [doc]);

  // Edges leaving a node that is counting down are drawn as transmitting.
  // Test bindings follow the real edges as dashed lines; they are not part of the document, and they only apply at the top graph.
  const { nodes, edges } = useMemo(() => {
    const running = new Set(localKeys(counting, at));
    return {
      nodes: doc.nodes,
      edges: [
        ...doc.edges.map((e) => ({ ...e, className: running.has(e.source) ? 'transmitting' : undefined })),
        ...(at.length === 0 ? testBindingEdges(root.nodes) : []),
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
    stepRun.current = null;
    setStepBusy(false);
    setStepDone(false);
    layerRun.current = null;
    setLayerBusy(false);
    setLayerDone(false);
    setPending(NO_IDS);
    setCounting(NO_IDS);
    setExecuting(NO_IDS);
    setValues({});
    setErrors({});
    setFailed(NO_IDS);
  }, [clearTimers]);

  // Project folder owned by the backend: autosaves the top graph and reloads it when it changes on disk.
  const project = useProject({ doc: root, setDoc: setRoot, onDocumentReplaced: clearRun });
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

  // The backend computes every value and timing. The results are then revealed on the timeline: each node
  // appears at RUN_FEEDBACK_MS plus its timing, and a delay node counts down only while its own wait runs.
  const run = useCallback(async (mode: RunMode) => {
    clearTimers();
    const seq = ++runSeq.current;
    stepRun.current = null;
    setStepBusy(false);
    setStepDone(false);
    layerRun.current = null;
    setLayerBusy(false);
    setLayerDone(false);
    setValues({});
    setCounting(NO_IDS);
    const all = nodePaths(root);
    setPending(new Set(all.map((p) => p.key)));
    setExecuting(new Set(all.filter((p) => p.node.type === CALC_EXEC).map((p) => p.key)));
    setErrors({});
    setFailed(NO_IDS);
    let result: RunResult;
    try {
      result = mode === 'test' ? await testGraph(root) : await runGraph(root);
    } catch (err) {
      if (seq === runSeq.current) {
        clearRun();
        window.alert(`计算失败：${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }
    if (seq !== runSeq.current) return;
    saveLastRun(runStorageKey, { signature: rootSignature, mode, at: Date.now(), result });
    setExecuting(NO_IDS);
    const { values: results, timing, errors: failures } = result;
    const failedKeys = new Set(result.failed ?? []);
    const after = (ms: number, fn: () => void) => {
      timers.current.push(window.setTimeout(fn, RUN_FEEDBACK_MS + ms));
    };
    for (const { key: id, node: n } of all) {
      const { start, end } = timing[id] ?? { start: 0, end: 0 };
      if ((n.type === CALC_DELAY || n.type === GRAPH_REF) && end > start) {
        after(start, () => setCounting((c) => new Set(c).add(id)));
      }
      // A 读取 node also carries one value per key, stored under `${id}:${keyId}`.
      const own = Object.keys(results).filter((k) => k === id || k.startsWith(`${id}:`));
      after(end, () => {
        setValues((v) => ({ ...v, ...Object.fromEntries(own.map((k) => [k, results[k]])) }));
        if (failures[id] !== undefined) setErrors((e) => ({ ...e, [id]: failures[id] }));
        if (failedKeys.has(id)) setFailed((f) => new Set(f).add(id));
        setPending((p) => without(p, id));
        setCounting((c) => without(c, id));
      });
    }
  }, [root, clearTimers, clearRun, rootSignature, runStorageKey]);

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

  // Reveals the next node of a stepped run: its own value and error, its ports, and the results inside a cluster.
  const revealStep = useCallback((session: StepSession) => {
    const id = session.order[session.cursor];
    if (!id) {
      setStepDone(true);
      return;
    }
    session.cursor += 1;
    const ownValues = Object.entries(session.result.values).filter(([key]) => isUnder(key, id));
    const ownErrors = Object.entries(session.result.errors).filter(([key]) => isUnder(key, id));
    const ownFailed = (session.result.failed ?? []).filter((key) => isUnder(key, id));
    if (ownValues.length > 0) setValues((v) => ({ ...v, ...Object.fromEntries(ownValues) }));
    if (ownErrors.length > 0) setErrors((e) => ({ ...e, ...Object.fromEntries(ownErrors) }));
    if (ownFailed.length > 0) setFailed((f) => new Set([...f, ...ownFailed]));
    setStepDone(session.cursor >= session.order.length);
  }, []);

  // Step runs the graph once on the first click, then reveals one node per click in run order.
  const stepOnce = useCallback(async () => {
    const session = stepRun.current;
    if (session && session.signature === rootSignature) {
      if (session.cursor >= session.order.length) return;
      revealStep(session);
      return;
    }
    clearTimers();
    const seq = ++runSeq.current;
    stepRun.current = null;
    layerRun.current = null;
    setLayerBusy(false);
    setLayerDone(false);
    setValues({});
    setErrors({});
    setFailed(NO_IDS);
    setPending(NO_IDS);
    setCounting(NO_IDS);
    setExecuting(NO_IDS);
    setStepDone(false);
    setStepBusy(true);
    let result: RunResult;
    try {
      result = await runGraph(root);
    } catch (err) {
      if (seq === runSeq.current) {
        setStepBusy(false);
        window.alert(`计算失败：${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }
    if (seq !== runSeq.current) return;
    setStepBusy(false);
    const keys = [...Object.keys(result.values), ...Object.keys(result.errors)];
    const order = stepOrder(root.nodes, root.edges).filter((id) => keys.some((key) => isUnder(key, id)));
    const next: StepSession = { signature: rootSignature, result, order, cursor: 0 };
    stepRun.current = next;
    if (order.length === 0) {
      setStepDone(true);
      return;
    }
    revealStep(next);
  }, [root, rootSignature, clearTimers, revealStep]);

  // Reveals every node of the next structural layer. Any failed node stops later layers.
  const revealLayer = useCallback((session: LayerSession) => {
    const layer = session.layers[session.cursor];
    if (!layer) {
      setLayerDone(true);
      return;
    }
    const ownValues = Object.entries(session.result.values).filter(([key]) => isUnderAny(key, layer));
    const ownErrors = Object.entries(session.result.errors).filter(([key]) => isUnderAny(key, layer));
    const ownFailed = (session.result.failed ?? []).filter((key) => isUnderAny(key, layer));
    if (ownValues.length > 0) setValues((v) => ({ ...v, ...Object.fromEntries(ownValues) }));
    if (ownErrors.length > 0) setErrors((e) => ({ ...e, ...Object.fromEntries(ownErrors) }));
    if (ownFailed.length > 0) setFailed((f) => new Set([...f, ...ownFailed]));
    session.cursor += 1;
    if (ownFailed.length > 0) {
      setLayerDone(true);
      return;
    }
    setLayerDone(session.cursor >= session.layers.length);
  }, []);

  // Layer step runs the graph once on the first click, then reveals one structural layer per click.
  const layerOnce = useCallback(async () => {
    const session = layerRun.current;
    if (session && session.signature === rootSignature) {
      if (session.cursor >= session.layers.length) return;
      revealLayer(session);
      return;
    }
    clearTimers();
    const seq = ++runSeq.current;
    stepRun.current = null;
    layerRun.current = null;
    setStepBusy(false);
    setStepDone(false);
    setValues({});
    setErrors({});
    setFailed(NO_IDS);
    setPending(NO_IDS);
    setCounting(NO_IDS);
    setExecuting(NO_IDS);
    setLayerDone(false);
    setLayerBusy(true);
    let result: RunResult;
    try {
      result = await runGraph(root);
    } catch (err) {
      if (seq === runSeq.current) {
        setLayerBusy(false);
        window.alert(`计算失败：${err instanceof Error ? err.message : String(err)}`);
      }
      return;
    }
    if (seq !== runSeq.current) return;
    setLayerBusy(false);
    const keys = [...Object.keys(result.values), ...Object.keys(result.errors)];
    const layers = stepLayers(root.nodes, root.edges)
      .map((layer) => layer.filter((id) => keys.some((key) => isUnder(key, id))))
      .filter((layer) => layer.length > 0);
    const next: LayerSession = { signature: rootSignature, result, layers, cursor: 0 };
    layerRun.current = next;
    if (layers.length === 0) {
      setLayerDone(true);
      return;
    }
    revealLayer(next);
  }, [root, rootSignature, clearTimers, revealLayer]);

  // Editing the document invalidates both stepped runs.
  useEffect(() => {
    if (stepRun.current && stepRun.current.signature !== rootSignature) {
      stepRun.current = null;
      setStepBusy(false);
      setStepDone(false);
    }
    if (layerRun.current && layerRun.current.signature !== rootSignature) {
      layerRun.current = null;
      setLayerBusy(false);
      setLayerDone(false);
    }
  }, [rootSignature]);

  // Like play, stepping works on the project's main graph.
  const pendingStep = useRef(false);
  const stepMain = useCallback(() => {
    if (project.path && project.active !== MAIN_GRAPH) {
      pendingStep.current = true;
      void project.selectGraph(MAIN_GRAPH);
      return;
    }
    void stepOnce();
  }, [project, stepOnce]);
  useEffect(() => {
    if (pendingStep.current && project.active === MAIN_GRAPH) {
      pendingStep.current = false;
      void stepOnce();
    }
  }, [project.active, stepOnce]);

  const pendingLayer = useRef(false);
  const layerMain = useCallback(() => {
    if (project.path && project.active !== MAIN_GRAPH) {
      pendingLayer.current = true;
      void project.selectGraph(MAIN_GRAPH);
      return;
    }
    void layerOnce();
  }, [project, layerOnce]);
  useEffect(() => {
    if (pendingLayer.current && project.active === MAIN_GRAPH) {
      pendingLayer.current = false;
      void layerOnce();
    }
  }, [project.active, layerOnce]);

  // Test runs bind their inputs to the 入口 nodes of the top graph.
  const entries = useMemo(() => testEntries(root.nodes), [root.nodes]);

  const updateNode = useCallback(
    (id: string, patch: Record<string, unknown>) =>
      setDoc((d) => ({
        ...d,
        nodes: d.nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)),
      })),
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
    setRoot((d) => resetDocument(d));
  }, [setRoot, clearRun, runStorageKey]);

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
      setScope([]);
      setRoot(next);
    },
    [setRoot, clearRun],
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
        window.alert(`打开示例失败：${err instanceof Error ? err.message : String(err)}`);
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
  const onNodesChange = useCallback(
    (changes: NodeChange[]) =>
      setDoc((d) => {
        const nodes = applyNodeChanges(changes, d.nodes);
        const moved = new Set(changes.flatMap((c) => (c.type === 'position' && c.position ? [c.id] : [])));
        return { ...d, nodes: moved.size > 0 ? keepApart(nodes, moved) : nodes };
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

  // Right-click menu for the canvas, a node, or a selection. A node that is not yet selected becomes the selection.
  const openMenu = useCallback(
    (event: PointerLike, clickedId?: string) => {
      event.preventDefault();
      const clicked = clickedId ? doc.nodes.find((n) => n.id === clickedId) : undefined;
      const replaceSelection = clicked !== undefined && !clicked.selected;
      if (replaceSelection) {
        setDoc((d) => ({ ...d, nodes: d.nodes.map((n) => ({ ...n, selected: n.id === clickedId })) }));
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
        { label: '复制', hint: 'Ctrl+C', disabled: selected.length === 0, onSelect: () => copyNodeList(selected) },
        { label: '粘贴', hint: 'Ctrl+V', disabled: !clipboard.current, onSelect: paste },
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
    [doc, setDoc, cluster, uncluster, copyNodeList, paste, arrangeNodes, updateNode],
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
          <div className="shortcut-bar" role="toolbar" aria-label="快捷工具栏">
            <div className="toolbar edit" role="group" aria-label="放置工具">
              {toolButton(BOUNDARY_IN, '入口')}
              {toolButton(BOUNDARY_OUT, '出口')}
              {NODE_KINDS.filter((k) => k.palette).map((k) => toolButton(k.type, k.label))}
              {toolButton(NOTE, '注释')}
              {toolButton(GRAPH_REF, '子图')}
              {toolButton(CALC_TEST_INPUT, '测试输入')}
            </div>
            <div className="toolbar playback" role="group" aria-label="播放与重置">
              <button type="button" onClick={playMain} disabled={pending.size > 0} aria-busy={pending.size > 0}>
                {pending.size > 0 ? '运行中…' : '播放'}
              </button>
              <button type="button" onClick={stepMain} disabled={stepBusy || stepDone} aria-busy={stepBusy}>
                {stepBusy ? '步进中…' : '步进'}
              </button>
              <button type="button" onClick={layerMain} disabled={layerBusy || layerDone} aria-busy={layerBusy}>
                {layerBusy ? '步进中…' : '步进（按层）'}
              </button>
              <button type="button" onClick={reset}>重置</button>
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
