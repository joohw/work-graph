import { useMemo } from 'react';
import { Background, Controls, ReactFlow, type Node } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { initialDocument, useStoredDocument } from './graph/store';
import type { ClusterData } from './graph/cluster';

// Read-only window showing the inside of one cluster. It follows the main window through localStorage.
export function GroupView({ groupId }: { groupId: string }) {
  const doc = useStoredDocument(initialDocument);
  const cluster = doc.nodes.find((n) => n.id === groupId);

  const nodes = useMemo<Node[]>(
    () =>
      doc.nodes
        .filter((n) => n.parentId === groupId)
        .map(({ parentId: _parentId, extent: _extent, selected: _selected, ...rest }) => rest as Node),
    [doc.nodes, groupId],
  );

  const edges = useMemo(() => {
    const ids = new Set(nodes.map((n) => n.id));
    return doc.edges.filter((e) => ids.has(e.source) || ids.has(e.target));
  }, [doc.edges, nodes]);

  const label = (cluster?.data as Partial<ClusterData> | undefined)?.label ?? 'Cluster';

  return (
    <div className="app">
      <header className="app-header">
        <strong>{label}</strong>
        <span className="muted">只读 · 与主窗口同步</span>
      </header>
      <main className="canvas">
        {cluster ? (
          <ReactFlow
            nodes={nodes}
            edges={edges}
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
