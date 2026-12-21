import { useMemo } from 'react';
import { Background, Controls, ReactFlow } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { BoundaryNode } from './BoundaryNode';
import { initialDocument, useStoredDocument } from './graph/store';
import { boundaryView, BOUNDARY_IN, BOUNDARY_OUT, type ClusterData } from './graph/cluster';

const nodeTypes = { [BOUNDARY_IN]: BoundaryNode, [BOUNDARY_OUT]: BoundaryNode };

// Read-only window showing the inside of one cluster. It follows the main window through localStorage.
export function GroupView({ groupId }: { groupId: string }) {
  const doc = useStoredDocument(initialDocument);
  const cluster = doc.nodes.find((n) => n.id === groupId);
  const label = (cluster?.data as Partial<ClusterData> | undefined)?.label ?? 'Cluster';

  const view = useMemo(() => boundaryView(doc, groupId), [doc, groupId]);

  return (
    <div className="app">
      <header className="app-header">
        <strong>{label}</strong>
        <span className="muted">只读 · 与主窗口同步</span>
      </header>
      <main className="canvas">
        {cluster ? (
          <ReactFlow
            nodes={view.nodes}
            edges={view.edges}
            nodeTypes={nodeTypes}
            nodesDraggable={false}
            nodesConnectable={false}
            elementsSelectable={false}
            fitView
          >
            <Background />
            <Controls />
          </ReactFlow>
        ) : (
          <p className="muted empty">该 cluster 不存在，可能已被拆散。</p>
        )}
      </main>
    </div>
  );
}
