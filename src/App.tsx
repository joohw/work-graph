import { useCallback, useEffect } from 'react';
import {
  Background,
  Controls,
  MiniMap,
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
import { ClusterNode } from './ClusterNode';
import { createCluster, dissolveCluster } from './graph/cluster';
import { initialDocument, useSharedDocument, type GraphDocument } from './graph/store';

const nodeTypes = { cluster: ClusterNode };

function openClusterWindow(clusterId: string) {
  const url = `${window.location.pathname}?group=${encodeURIComponent(clusterId)}`;
  window.open(url, `cluster-${clusterId}`, 'width=900,height=640');
}

export function App() {
  const [doc, setDoc] = useSharedDocument(initialDocument);
  const { nodes, edges } = doc;

  const onNodesChange = useCallback(
    (changes: NodeChange[]) =>
      setDoc((d) => {
        // Deleting a cluster dissolves it first, so its members and boundary edges are kept.
        const removed = changes.flatMap((c) =>
          c.type === 'remove' && d.nodes.some((n) => n.id === c.id && n.type === 'cluster') ? [c.id] : [],
        );
        let next: GraphDocument = d;
        for (const id of removed) next = dissolveCluster(next, id);
        const rest = changes.filter((c) => !(c.type === 'remove' && removed.includes(c.id)));
        return { ...next, nodes: applyNodeChanges(rest, next.nodes) };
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
    if (node.type === 'cluster') openClusterWindow(node.id);
  }, []);

  return (
    <div className="app">
      <header className="app-header">
        <strong>work-graph</strong>
        <div className="toolbar">
          <button type="button" onClick={cluster}>打组 Ctrl+G</button>
          <button type="button" onClick={uncluster}>拆散 Ctrl+Shift+G</button>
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
          fitView
        >
          <Background />
          <Controls />
          <MiniMap />
        </ReactFlow>
      </main>
    </div>
  );
}
