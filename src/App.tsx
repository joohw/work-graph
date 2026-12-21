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
import { CALC_ADD, CALC_DELAY, CALC_EXEC, CALC_FORMAT, CALC_NUMBER, canConnect, type ExecData, evaluateCalc, isOccupiedSingle, nextInputHandle, replaceInput, resetNumbers, scheduleCalc, type CalcValue } from './calc/calc';
import { CalcContext } from './calc/context';
import {
  BOUNDARY_IN,
  BOUNDARY_OUT,
  createCluster,
  deleteCluster,
  dissolveCluster,
  type ClusterData,
} from './graph/cluster';
import { downloadDocument, initialDocument, parseDocument, useSharedDocument, type GraphDocument } from './graph/store';
import { nodeTypes } from './nodeTypes';

type PaletteKind =
  | typeof CALC_NUMBER
  | typeof CALC_ADD
  | typeof CALC_FORMAT
  | typeof CALC_DELAY
  | typeof CALC_EXEC
  | typeof BOUNDARY_IN
  | typeof BOUNDARY_OUT;

// Minimum time the running state stays visible before a one-shot result is shown.
const RUN_FEEDBACK_MS = 450;
const NO_IDS: ReadonlySet<string> = new Set<string>();

function without(ids: ReadonlySet<string>, id: string): ReadonlySet<string> {
  if (!ids.has(id)) return ids;
  const next = new Set(ids);
  next.delete(id);
  return next;
}

const defaultData: Record<PaletteKind, Record<string, unknown>> = {
  [CALC_NUMBER]: { label: '数字', value: 1, initial: 1 },
  [CALC_ADD]: {},
  [CALC_FORMAT]: { precision: 2, grouping: true },
  [CALC_DELAY]: { label: '延迟', ms: 1000 },
  [CALC_EXEC]: { label: '执行', code: 'return inputs.reduce((sum, v) => sum + Number(v), 0);' },
  [BOUNDARY_IN]: { label: '入口' },
  [BOUNDARY_OUT]: { label: '出口' },
};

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

function Editor() {
  const [doc, setDoc] = useSharedDocument(initialDocument);
  const [openClusterId, setOpenClusterId] = useState<string | null>(null);
  const [codeNodeId, setCodeNodeId] = useState<string | null>(null);
  // Palette tool armed for placement: the next canvas click places one node of this kind.
  const [tool, setTool] = useState<PaletteKind | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  // Calculated outputs stay empty until the user explicitly runs the graph once.
  const [values, setValues] = useState<Record<string, CalcValue>>({});
  // Nodes whose result has not been revealed yet in the current run.
  const [pending, setPending] = useState<ReadonlySet<string>>(NO_IDS);
  // Delay nodes counting down their wait right now.
  const [counting, setCounting] = useState<ReadonlySet<string>>(NO_IDS);
  const timers = useRef<number[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const { screenToFlowPosition } = useReactFlow();
  // Written by HoldTracker during a drag; read by the drop handler. A ref keeps the editor from re-rendering.
  const holdLatest = useRef<HoldLatest>({ targetId: null, ready: false });
  const isHoldCandidate = useCallback((id: string) => isOccupiedSingle(doc.nodes, doc.edges, id), [doc]);

  // Hidden members are kept in the document; edges touching them are hidden too.
  // Edges leaving a node that is counting down are drawn as transmitting.
  const { nodes, edges } = useMemo(() => {
    const hiddenIds = new Set(doc.nodes.filter((n) => n.hidden).map((n) => n.id));
    return {
      nodes: doc.nodes,
      edges: doc.edges.map((e) => ({
        ...e,
        hidden: hiddenIds.has(e.source) || hiddenIds.has(e.target),
        className: counting.has(e.source) ? 'transmitting' : undefined,
      })),
    };
  }, [doc, counting]);

  const clearTimers = useCallback(() => {
    for (const t of timers.current) window.clearTimeout(t);
    timers.current = [];
  }, []);

  // Each node's result is revealed once it is ready: RUN_FEEDBACK_MS plus any delay upstream of it.
  // A delay node is marked as counting only while its own wait runs.
  const run = useCallback(() => {
    clearTimers();
    const results = evaluateCalc(doc.nodes, doc.edges);
    const timing = scheduleCalc(doc.nodes, doc.edges);
    const after = (ms: number, fn: () => void) => {
      timers.current.push(window.setTimeout(fn, RUN_FEEDBACK_MS + ms));
    };
    setValues({});
    setCounting(NO_IDS);
    setPending(new Set(doc.nodes.map((n) => n.id)));
    for (const n of doc.nodes) {
      const id = n.id;
      const { start, end } = timing[id] ?? { start: 0, end: 0 };
      if (n.type === CALC_DELAY && end > start) {
        after(start, () => setCounting((c) => new Set(c).add(id)));
      }
      after(end, () => {
        setValues((v) => ({ ...v, [id]: results[id] }));
        setPending((p) => without(p, id));
        setCounting((c) => without(c, id));
      });
    }
  }, [doc, clearTimers]);

  useEffect(() => clearTimers, [clearTimers]);

  const updateNode = useCallback(
    (id: string, patch: Record<string, unknown>) =>
      setDoc((d) => ({
        ...d,
        nodes: d.nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)),
      })),
    [setDoc],
  );

  const calcContext = useMemo(() => ({ values, running: counting, updateNode }), [values, counting, updateNode]);

  // Stops the current run and clears its results.
  const clearRun = useCallback(() => {
    clearTimers();
    setPending(NO_IDS);
    setCounting(NO_IDS);
    setValues({});
  }, [clearTimers]);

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
            data: { ...defaultData[tool] },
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
          const targetHandle = nextInputHandle(type, connection.target!, d.edges);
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
    (connection: { source: string; target: string }) =>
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
      if (clicked?.type === CALC_EXEC) {
        const execId = clicked.id;
        items.push({ label: '编辑代码', onSelect: () => setCodeNodeId(execId) });
      }
      setMenu({ x: event.clientX, y: event.clientY, items });
    },
    [doc, setDoc, cluster, uncluster],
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

  const onNodeDoubleClick = useCallback((_: unknown, node: Node) => {
    if (node.type === 'cluster') setOpenClusterId(node.id);
  }, []);

  const pick = (kind: PaletteKind) => setTool((t) => (t === kind ? null : kind));
  const toolButton = (kind: PaletteKind, label: string) => (
    <button
      type="button"
      aria-pressed={tool === kind}
      className={tool === kind ? 'armed' : undefined}
      onClick={() => pick(kind)}
    >
      {label}
    </button>
  );

  return (
    <CalcContext.Provider value={calcContext}>
      <div className="app">
        <header className="app-header">
          <strong>work-graph</strong>
          <div className="toolbar edit" role="toolbar" aria-label="放置工具">
            {toolButton(BOUNDARY_IN, '入口')}
            {toolButton(BOUNDARY_OUT, '出口')}
            {toolButton(CALC_NUMBER, '数字')}
            {toolButton(CALC_ADD, '加法')}
            {toolButton(CALC_FORMAT, '格式化')}
            {toolButton(CALC_DELAY, '延迟')}
            {toolButton(CALC_EXEC, '执行')}
          </div>
          <div className="toolbar playback" role="group" aria-label="播放与重置">
            <button type="button" onClick={run} disabled={pending.size > 0} aria-busy={pending.size > 0}>
              {pending.size > 0 ? '运行中…' : '播放'}
            </button>
            <button type="button" onClick={reset}>重置</button>
          </div>
          <div className="toolbar file" role="group" aria-label="文件">
            <button type="button" onClick={() => fileInput.current?.click()}>导入</button>
            <button type="button" onClick={() => downloadDocument(doc)}>导出</button>
            <input
              ref={fileInput}
              type="file"
              accept=".json,.wg.json,application/json"
              hidden
              onChange={onImportFile}
            />
          </div>
        </header>
        <main className={`canvas${tool ? ' placing' : ''}`}>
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
            fitView
          >
            <Background />
            <Controls />
            <HoldTracker isCandidate={isHoldCandidate} latest={holdLatest} />
          </ReactFlow>
        </main>
        {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={closeMenu} />}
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
