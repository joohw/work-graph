import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Background,
  Controls,
  Position,
  ReactFlow,
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  type Connection,
  type EdgeChange,
  type Node,
  type NodeChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { ClusterDialog } from './ClusterDialog';
import { CALC_ADD, CALC_FORMAT, CALC_NUMBER, evaluateCalc, resetNumbers, stepNumbers } from './calc/calc';
import { CalcContext } from './calc/context';
import { BOUNDARY_IN, BOUNDARY_OUT, createCluster, dissolveCluster, type ClusterData } from './graph/cluster';
import { initialDocument, useSharedDocument, type GraphDocument } from './graph/store';
import { nodeTypes } from './nodeTypes';

type CalcKind = typeof CALC_NUMBER | typeof CALC_ADD | typeof CALC_FORMAT;

// Playback advances every number node by its step once per second.
const TICK_MS = 1000;

export function App() {
  const [doc, setDoc] = useSharedDocument(initialDocument);
  const [openClusterId, setOpenClusterId] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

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

  const addCalcNode = useCallback(
    (kind: CalcKind) =>
      setDoc((d) => {
        const data: Record<string, unknown> =
          kind === CALC_NUMBER
            ? { label: '数字', value: 1, initial: 1, step: 1 }
            : kind === CALC_FORMAT
              ? { precision: 2, grouping: true }
              : {};
        const node: Node = {
          id: `${kind}-${Date.now()}`,
          type: kind,
          position: { x: 0, y: 360 + (d.nodes.length % 4) * 110 },
          sourcePosition: Position.Right,
          targetPosition: Position.Left,
          data,
        };
        return { ...d, nodes: [...d.nodes, node] };
      }),
    [setDoc],
  );

  const onNodesChange = useCallback(
    (changes: NodeChange[]) =>
      setDoc((d) => {
        // Deleting a cluster dissolves it first, so its members and boundary edges are kept.
        const removed = changes.flatMap((c) =>
          c.type === 'remove' && d.nodes.some((n) => n.id === c.id && n.type === 'cluster') ? [c.id] : [],
        );
        let base: GraphDocument = d;
        for (const id of removed) base = dissolveCluster(base, id);
        const rest = changes.filter((c) => !(c.type === 'remove' && removed.includes(c.id)));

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
        return { ...base, nodes };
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

  const cluster = useCallback(() => {
    setDoc((d) => {
      const ids = d.nodes.filter((n) => n.selected).map((n) => n.id);
      return createCluster(d, ids, `cluster-${Date.now()}`, 'Cluster');
    });
  }, [setDoc]);

  const uncluster = useCallback(() => {
    setDoc((d) => d.nodes.reduce((acc, n) => (n.selected && n.type === 'cluster' ? dissolveCluster(acc, n.id) : acc), d));
  }, [setDoc]);

  const addPlaceholder = useCallback((type: typeof BOUNDARY_IN | typeof BOUNDARY_OUT) => {
    setDoc((d) => ({
      ...d,
      nodes: [
        ...d.nodes,
        {
          id: `${type}-${Date.now()}`,
          type,
          position: { x: 0, y: 240 },
          data: { label: type === BOUNDARY_IN ? '入口' : '出口' },
        },
      ],
    }));
  }, [setDoc]);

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

  return (
    <CalcContext.Provider value={calcContext}>
      <div className="app">
        <header className="app-header">
          <strong>work-graph</strong>
          <div className="toolbar edit">
            <button type="button" onClick={cluster}>打组 Ctrl+G</button>
            <button type="button" onClick={uncluster}>拆散 Ctrl+Shift+G</button>
            <button type="button" onClick={() => addPlaceholder(BOUNDARY_IN)}>+ 入口</button>
            <button type="button" onClick={() => addPlaceholder(BOUNDARY_OUT)}>+ 出口</button>
            <button type="button" onClick={() => addCalcNode(CALC_NUMBER)}>+ 数字</button>
            <button type="button" onClick={() => addCalcNode(CALC_ADD)}>+ 加法</button>
            <button type="button" onClick={() => addCalcNode(CALC_FORMAT)}>+ 格式化</button>
          </div>
          <div className="toolbar playback" role="group" aria-label="播放控制">
            <button type="button" aria-pressed={running} onClick={() => setRunning((r) => !r)}>
              {running ? '暂停' : '播放'}
            </button>
            <button type="button" onClick={reset}>重置</button>
          </div>
        </header>
        <main className="canvas">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onNodeDoubleClick={onNodeDoubleClick}
            selectionOnDrag
            panOnDrag={[1, 2]}
            deleteKeyCode={['Delete']}
            fitView
          >
            <Background />
            <Controls />
          </ReactFlow>
        </main>
        {openClusterId && (
          <ClusterDialog doc={doc} clusterId={openClusterId} onClose={() => setOpenClusterId(null)} />
        )}
      </div>
    </CalcContext.Provider>
  );
}
