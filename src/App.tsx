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
import { GroupNode } from './GroupNode';
import { groupNodes, ungroupNodes } from './graph/grouping';
import { initialDocument, useSharedDocument } from './graph/store';

const nodeTypes = { group: GroupNode };

function openGroupWindow(groupId: string) {
  const url = `${window.location.pathname}?group=${encodeURIComponent(groupId)}`;
  window.open(url, `group-${groupId}`, 'width=900,height=640');
}

export function App() {
  const [doc, setDoc] = useSharedDocument(initialDocument);
  const { nodes, edges } = doc;

  const onNodesChange = useCallback(
    (changes: NodeChange[]) =>
      setDoc((d) => {
        // Deleting a group must release its children first, so they keep their absolute positions.
        const removedGroups = changes.flatMap((c) =>
          c.type === 'remove' && d.nodes.some((n) => n.id === c.id && n.type === 'group') ? [c.id] : [],
        );
        let base = d.nodes;
        for (const id of removedGroups) base = ungroupNodes(base, id);
        const rest = changes.filter((c) => !(c.type === 'remove' && removedGroups.includes(c.id)));
        return { ...d, nodes: applyNodeChanges(rest, base) };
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

  const group = useCallback(() => {
    setDoc((d) => {
      const ids = d.nodes.filter((n) => n.selected).map((n) => n.id);
      return { ...d, nodes: groupNodes(d.nodes, ids, `group-${Date.now()}`, 'Group') };
    });
  }, [setDoc]);

  const ungroup = useCallback(() => {
    setDoc((d) => {
      let next = d.nodes;
      for (const n of d.nodes) {
        if (n.selected && n.type === 'group') next = ungroupNodes(next, n.id);
      }
      return { ...d, nodes: next };
    });
  }, [setDoc]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'g') return;
      event.preventDefault();
      if (event.shiftKey) ungroup();
      else group();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [group, ungroup]);

  const onNodeDoubleClick = useCallback((_: unknown, node: Node) => {
    if (node.type === 'group') openGroupWindow(node.id);
  }, []);

  return (
    <div className="app">
      <header className="app-header">
        <strong>work-graph</strong>
        <div className="toolbar">
          <button type="button" onClick={group}>打组 Ctrl+G</button>
          <button type="button" onClick={ungroup}>拆散 Ctrl+Shift+G</button>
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
