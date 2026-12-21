import { useCallback, useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent } from 'react';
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
import { ContextMenu, type MenuItem } from './ContextMenu';
import { CALC_ADD, CALC_FORMAT, CALC_NUMBER, evaluateCalc, resetNumbers, stepNumbers } from './calc/calc';
import { CalcContext } from './calc/context';
import {
  BOUNDARY_IN,
  BOUNDARY_OUT,
  createCluster,
  deleteCluster,
  dissolveCluster,
  type ClusterData,
} from './graph/cluster';
import { initialDocument, useSharedDocument, type GraphDocument } from './graph/store';
import { nodeTypes } from './nodeTypes';

type PaletteKind = typeof CALC_NUMBER | typeof CALC_ADD | typeof CALC_FORMAT | typeof BOUNDARY_IN | typeof BOUNDARY_OUT;

// Playback advances every number node by its step once per second.
const TICK_MS = 1000;

const defaultData: Record<PaletteKind, Record<string, unknown>> = {
  [CALC_NUMBER]: { label: '数字', value: 1, initial: 1, step: 1 },
  [CALC_ADD]: {},
  [CALC_FORMAT]: { precision: 2, grouping: true },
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
  const [running, setRunning] = useState(false);
  // Palette tool armed for placement: the next canvas click places one node of this kind.
  const [tool, setTool] = useState<PaletteKind | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const { screenToFlowPosition } = useReactFlow();

  // Hidden members are kept in the document; edges touching them are hidden too.
  const { nodes, edges } = useMemo(() => {
    const hiddenIds = new Set(doc.nodes.filter((n) => n.hidden).map((n) => n.id));
    return {
      nodes: doc.nodes,
      edges: doc.edges.map((e) => ({ ...e, hidden: hiddenIds.has(e.source) || hiddenIds.has(e.target) })),
    };
  }, [doc]);

  const values = useMemo(() => evaluateCalc(doc.nodes, doc.edges), [doc]);

  const updateNode = useCallback(
    (id: string, patch: Record<string, unknown>) =>
      setDoc((d) => ({
        ...d,
        nodes: d.nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)),
      })),
    [setDoc],
  );

  const calcContext = useMemo(() => ({ values, updateNode }), [values, updateNode]);

  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setDoc((d) => ({ ...d, nodes: stepNumbers(d.nodes) })), TICK_MS);
    return () => window.clearInterval(timer);
  }, [running, setDoc]);

  const reset = useCallback(() => {
    setRunning(false);
    setDoc((d) => ({ ...d, nodes: resetNumbers(d.nodes) }));
  }, [setDoc]);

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

  const onConnect = useCallback(
    (connection: Connection) => setDoc((d) => ({ ...d, edges: addEdge(connection, d.edges) })),
    [setDoc],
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
      setMenu({
        x: event.clientX,
        y: event.clientY,
        items: [
          { label: '打组', hint: 'Ctrl+G', disabled: !canGroup, onSelect: cluster },
          { label: '拆散', hint: 'Ctrl+Shift+G', disabled: !canUngroup, onSelect: uncluster },
        ],
      });
    },
    [doc, setDoc, cluster, uncluster],
  );

  const closeMenu = useCallback(() => setMenu(null), []);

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
          </div>
          <div className="toolbar playback" role="group" aria-label="播放控制">
            <button type="button" aria-pressed={running} onClick={() => setRunning((r) => !r)}>
              {running ? '暂停' : '播放'}
            </button>
            <button type="button" onClick={reset}>重置</button>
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
          </ReactFlow>
        </main>
        {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={closeMenu} />}
        {openClusterId && (
          <ClusterDialog doc={doc} clusterId={openClusterId} onClose={() => setOpenClusterId(null)} />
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
