import { useCallback, useState } from 'react';
import {
  Background,
  Controls,
  MiniMap,
  Position,
  ReactFlow,
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

// Data flows left to right: input handles on the left, output handles on the right.
const flowHandles = { sourcePosition: Position.Right, targetPosition: Position.Left };

const initialNodes: Node[] = [
  { id: 'client', position: { x: 0, y: 80 }, data: { label: 'Client' }, ...flowHandles },
  { id: 'gateway', position: { x: 220, y: 80 }, data: { label: 'Gateway' }, ...flowHandles },
  { id: 'router', position: { x: 440, y: 80 }, data: { label: 'Router' }, ...flowHandles },
  { id: 'upstream', position: { x: 660, y: 80 }, data: { label: 'Upstream' }, ...flowHandles },
];

const initialEdges: Edge[] = [
  { id: 'e-client-gateway', source: 'client', target: 'gateway', animated: true },
  { id: 'e-gateway-router', source: 'gateway', target: 'router', animated: true },
  { id: 'e-router-upstream', source: 'router', target: 'upstream', animated: true },
];

export function App() {
  const [nodes, setNodes] = useState<Node[]>(initialNodes);
  const [edges, setEdges] = useState<Edge[]>(initialEdges);

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => setNodes((snapshot) => applyNodeChanges(changes, snapshot)),
    [],
  );
  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => setEdges((snapshot) => applyEdgeChanges(changes, snapshot)),
    [],
  );
  const onConnect = useCallback(
    (connection: Connection) => setEdges((snapshot) => addEdge(connection, snapshot)),
    [],
  );

  return (
    <div className="app">
      <header className="app-header">
        <strong>work-graph</strong>
      </header>
      <main className="canvas">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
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
