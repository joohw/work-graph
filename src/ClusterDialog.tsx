import { useEffect, useMemo } from 'react';
import { Background, Controls, ReactFlow } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { BoundaryNode } from './BoundaryNode';
import { boundaryView, BOUNDARY_IN, BOUNDARY_OUT, type ClusterData } from './graph/cluster';
import type { GraphDocument } from './graph/store';

const nodeTypes = { [BOUNDARY_IN]: BoundaryNode, [BOUNDARY_OUT]: BoundaryNode };

// Modal showing the inside of one cluster. It is read-only and reads the live document.
export function ClusterDialog({
  doc,
  clusterId,
  onClose,
}: {
  doc: GraphDocument;
  clusterId: string;
  onClose: () => void;
}) {
  const cluster = doc.nodes.find((n) => n.id === clusterId);
  const label = (cluster?.data as Partial<ClusterData> | undefined)?.label ?? 'Cluster';
  const view = useMemo(() => boundaryView(doc, clusterId), [doc, clusterId]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={label} onMouseDown={(e) => e.stopPropagation()}>
        <header className="dialog-header">
          <strong>{label}</strong>
          <span className="muted">只读</span>
          <button type="button" className="dialog-close" onClick={onClose} aria-label="关闭">×</button>
        </header>
        <div className="dialog-canvas">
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
        </div>
      </div>
    </div>
  );
}
