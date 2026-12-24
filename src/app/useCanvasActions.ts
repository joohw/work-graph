import { useCallback, useEffect, useRef, type MutableRefObject, type SetStateAction } from 'react';
import {
  Position,
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  useReactFlow,
  type Connection,
  type EdgeChange,
  type Node,
  type NodeChange,
} from '@xyflow/react';
import { newId } from '../../engine/document';
import type { KindSpec } from '../../engine/registry';
import { canConnect, hasNamedInputs, isOccupiedSingle, nextInputHandle, replaceInput } from '../calc/calc';
import { arrange } from '../graph/arrange';
import { CLUSTER } from '../graph/boundary';
import { copyNodes, pasteClipboard, type Clipboard } from '../graph/clipboard';
import { groupDocument, ungroupDocument } from '../graph/cluster';
import type { EditOptions, UndoStack } from '../graph/history';
import { clampNodeHeight, type HeightResizableNode } from '../graph/nodeHeight';
import type { GraphDocument } from '../graph/store';
import { GRAPH_REF } from '../graphRef';
import type { Locale, translate } from '../i18n';
import type { HoldLatest } from '../useHoldToReplace';
import { buildCanvasMenuItems } from './canvasContextMenu';
import { defaultDataOf, fitViewOptionsFor, isEditableTarget, type MenuState, type PointerLike } from './editorUtils';

interface UseCanvasActionsOptions {
  rootRef: MutableRefObject<GraphDocument>;
  setRoot: (next: GraphDocument) => void;
  doc: GraphDocument;
  at: string[];
  setDoc: (update: SetStateAction<GraphDocument>, options?: EditOptions) => void;
  history: UndoStack<GraphDocument>;
  kinds: KindSpec[];
  locale: Locale;
  t: typeof translate;
  effectiveReadOnly: boolean;
  topologyReadOnly: boolean;
  hasInspectedRun: boolean;
  setScope: (next: string[]) => void;
  selectGraph: (path: string) => Promise<void>;
  setMenu: (next: MenuState | null) => void;
  setCodeNodeId: (id: string | null) => void;
  setNoteNodeId: (id: string | null) => void;
}

export function useCanvasActions({
  rootRef,
  setRoot,
  doc,
  at,
  setDoc,
  history,
  kinds,
  locale,
  t,
  effectiveReadOnly,
  topologyReadOnly,
  hasInspectedRun,
  setScope,
  selectGraph,
  setMenu,
  setCodeNodeId,
  setNoteNodeId,
}: UseCanvasActionsOptions) {
  const clipboard = useRef<Clipboard | null>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const holdLatest = useRef<HoldLatest>({ targetId: null, ready: false });
  const dragKey = useRef<string | null>(null);
  const dragCount = useRef(0);
  const heightDragKey = useRef<string | null>(null);
  const heightDragCount = useRef(0);
  const { screenToFlowPosition, fitView, deleteElements } = useReactFlow();

  const isHoldCandidate = useCallback(
    (id: string) => isOccupiedSingle(kinds, doc.nodes, doc.edges, id),
    [kinds, doc],
  );

  const updateNode = useCallback(
    (id: string, patch: Record<string, unknown>) => {
      if (effectiveReadOnly) return;
      setDoc(
        (d) => ({
          ...d,
          nodes: d.nodes.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)),
        }),
        { merge: `data:${id}` },
      );
    },
    [setDoc, effectiveReadOnly],
  );

  const setNodeHeight = useCallback(
    (id: string, height: number | undefined, dragging: boolean) => {
      if (effectiveReadOnly) return;
      let merge: string | undefined;
      if (dragging) {
        if (heightDragKey.current === null) heightDragKey.current = `height-${++heightDragCount.current}`;
        merge = heightDragKey.current;
      } else {
        merge = heightDragKey.current ?? undefined;
        heightDragKey.current = null;
      }
      setDoc(
        (d) => ({
          ...d,
          nodes: d.nodes.map((node) => {
            if (node.id !== id) return node;
            const { heightOverride: _old, ...rest } = node as typeof node & HeightResizableNode;
            if (height === undefined) return rest as typeof node;
            return { ...rest, heightOverride: clampNodeHeight(height) } as typeof node;
          }),
        }),
        merge !== undefined ? { merge } : undefined,
      );
    },
    [setDoc, effectiveReadOnly],
  );

  const addNodeAt = useCallback(
    (kind: string, position: { x: number; y: number }) => {
      if (topologyReadOnly) return;
      setDoc((d) => ({
        ...d,
        nodes: [
          ...d.nodes,
          {
            id: newId(kind),
            type: kind,
            position,
            sourcePosition: Position.Right,
            targetPosition: Position.Left,
            data: { ...defaultDataOf(kinds, kind) },
          },
        ],
      }));
    },
    [kinds, setDoc, topologyReadOnly],
  );

  const onNodesChange = useCallback(
    (changes: NodeChange[]) => {
      if (hasInspectedRun) return;
      const nextChanges = topologyReadOnly
        ? changes.filter((c) => c.type === 'select' || c.type === 'dimensions')
        : changes;
      if (nextChanges.length === 0) return;
      let merge: string | undefined;
      if (nextChanges.some((c) => c.type === 'position')) {
        const dragging = nextChanges.some((c) => c.type === 'position' && c.dragging);
        if (dragging && dragKey.current === null) dragKey.current = `drag-${++dragCount.current}`;
        merge = dragKey.current ?? undefined;
        if (!dragging) dragKey.current = null;
      }
      setDoc(
        (d) => ({ ...d, nodes: applyNodeChanges(nextChanges, d.nodes) }),
        topologyReadOnly || nextChanges.every((c) => c.type === 'select' || c.type === 'dimensions')
          ? { track: 'skip' }
          : { merge },
      );
    },
    [setDoc, topologyReadOnly, hasInspectedRun],
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      if (hasInspectedRun) return;
      const nextChanges = topologyReadOnly ? changes.filter((c) => c.type === 'select') : changes;
      if (nextChanges.length === 0) return;
      setDoc(
        (d) => ({ ...d, edges: applyEdgeChanges(nextChanges, d.edges) }),
        topologyReadOnly || nextChanges.every((c) => c.type === 'select') ? { track: 'skip' } : undefined,
      );
    },
    [setDoc, topologyReadOnly, hasInspectedRun],
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      if (topologyReadOnly) return;
      if (!connection.source || !connection.target) return;
      if (canConnect(kinds, doc.nodes, doc.edges, connection)) {
        setDoc((d) => {
          const type = d.nodes.find((n) => n.id === connection.target)?.type;
          const named = hasNamedInputs(kinds, type);
          const targetHandle = named
            ? connection.targetHandle
            : nextInputHandle(kinds, type, connection.target!, d.edges);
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
    [kinds, doc, setDoc, topologyReadOnly],
  );

  const isValidConnection = useCallback(
    (connection: { source: string; target: string; targetHandle?: string | null }) =>
      !topologyReadOnly &&
      (canConnect(kinds, doc.nodes, doc.edges, connection) ||
        (connection.source !== connection.target &&
          isOccupiedSingle(kinds, doc.nodes, doc.edges, connection.target))),
    [kinds, doc, topologyReadOnly],
  );

  const cluster = useCallback(() => {
    if (topologyReadOnly) return;
    const edit = groupDocument(doc, doc.nodes.filter((n) => n.selected).map((n) => n.id), 'Cluster');
    if (edit.ok) setDoc(edit.doc);
  }, [doc, setDoc, topologyReadOnly]);

  const uncluster = useCallback(() => {
    if (topologyReadOnly) return;
    let next = doc;
    for (const n of doc.nodes) {
      if (!n.selected || n.type !== CLUSTER) continue;
      const edit = ungroupDocument(next, n.id);
      if (!edit.ok) return;
      next = edit.doc;
    }
    setDoc(next);
  }, [doc, setDoc, topologyReadOnly]);

  const arrangeNodes = useCallback(() => {
    if (topologyReadOnly) return;
    const selected = doc.nodes.filter((n) => n.selected);
    const subset = selected.length > 1 ? selected : doc.nodes;
    const ids = new Set(subset.map((n) => n.id));
    const fixed = selected.length > 1 ? doc.nodes.filter((n) => !ids.has(n.id)) : [];
    const arranged = arrange(
      subset,
      doc.edges.filter((e) => ids.has(e.source) && ids.has(e.target)),
      fixed,
    );
    const positions = new Map(arranged.map((n) => [n.id, n.position] as const));
    setDoc((d) => ({
      ...d,
      nodes: d.nodes.map((n) => (positions.has(n.id) ? { ...n, position: positions.get(n.id)! } : n)),
    }));
  }, [doc, setDoc, topologyReadOnly]);

  const copyNodeList = useCallback(
    (nodes: Node[]) => {
      const clip = copyNodes(nodes, doc.edges);
      if (clip) clipboard.current = clip;
    },
    [doc.edges],
  );

  const paste = useCallback(() => {
    if (topologyReadOnly) return;
    const clip = clipboard.current;
    if (!clip) return;
    const anchor = pointer.current ? screenToFlowPosition(pointer.current) : undefined;
    const next = pasteClipboard(clip, anchor);
    setDoc((d) => ({
      ...d,
      nodes: [...d.nodes.map((n) => (n.selected ? { ...n, selected: false } : n)), ...next.nodes],
      edges: [...d.edges, ...next.edges],
    }));
  }, [setDoc, screenToFlowPosition, topologyReadOnly]);

  const undo = useCallback(() => {
    if (topologyReadOnly) return;
    const previous = history.undo(rootRef.current);
    if (!previous) return;
    rootRef.current = previous;
    setRoot(previous);
  }, [history, rootRef, setRoot, topologyReadOnly]);

  const redo = useCallback(() => {
    if (topologyReadOnly) return;
    const next = history.redo(rootRef.current);
    if (!next) return;
    rootRef.current = next;
    setRoot(next);
  }, [history, rootRef, setRoot, topologyReadOnly]);

  const cut = useCallback(
    (nodes: Node[]) => {
      if (topologyReadOnly || nodes.length === 0) return;
      copyNodeList(nodes);
      void deleteElements({ nodes });
    },
    [copyNodeList, deleteElements, topologyReadOnly],
  );

  const selectAll = useCallback(() => {
    if (hasInspectedRun) return;
    setDoc(
      (d) => ({
        ...d,
        nodes: d.nodes.map((n) => (n.selected ? n : { ...n, selected: true })),
        edges: d.edges.map((e) => (e.selected ? e : { ...e, selected: true })),
      }),
      { track: 'skip' },
    );
  }, [setDoc, hasInspectedRun]);

  const openMenu = useCallback(
    (event: PointerLike, clickedId?: string) => {
      event.preventDefault();
      const clicked = clickedId ? doc.nodes.find((n) => n.id === clickedId) : undefined;
      const replaceSelection = !hasInspectedRun && clicked !== undefined && !clicked.selected;
      if (replaceSelection) {
        setDoc(
          (d) => ({ ...d, nodes: d.nodes.map((n) => ({ ...n, selected: n.id === clickedId })) }),
          { track: 'skip' },
        );
      }
      const selected = replaceSelection ? [clicked] : doc.nodes.filter((n) => n.selected);
      const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      const items = buildCanvasMenuItems({
        clicked,
        selected,
        totalNodes: doc.nodes.length,
        position,
        topologyReadOnly,
        effectiveReadOnly,
        kinds,
        locale,
        canUndo: history.canUndo,
        canRedo: history.canRedo,
        hasClipboard: Boolean(clipboard.current),
        t,
        onEditCode: setCodeNodeId,
        onEditNote: setNoteNodeId,
        onAddNode: addNodeAt,
        onCluster: cluster,
        onUncluster: uncluster,
        onUndo: undo,
        onRedo: redo,
        onCut: cut,
        onCopy: copyNodeList,
        onPaste: paste,
        onSelectAll: selectAll,
      });
      setMenu({ x: event.clientX, y: event.clientY, items });
    },
    [
      kinds,
      doc,
      setDoc,
      cluster,
      uncluster,
      copyNodeList,
      paste,
      history,
      undo,
      redo,
      cut,
      selectAll,
      screenToFlowPosition,
      addNodeAt,
      locale,
      t,
      effectiveReadOnly,
      topologyReadOnly,
      hasInspectedRun,
      setMenu,
      setCodeNodeId,
      setNoteNodeId,
    ],
  );

  const closeMenu = useCallback(() => setMenu(null), [setMenu]);

  const goTo = useCallback(
    (next: string[]) => {
      setScope(next);
      requestAnimationFrame(() => fitView({ duration: 200, ...fitViewOptionsFor(next.length > 0) }));
    },
    [setScope, fitView],
  );

  const onNodeDoubleClick = useCallback(
    (_: unknown, node: Node) => {
      if (node.type === CLUSTER) goTo([...at, node.id]);
      if (node.type === GRAPH_REF) {
        const target = (node.data as { path?: string }).path;
        if (target) void selectGraph(target);
      }
    },
    [selectGraph, at, goTo],
  );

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
      const selected = doc.nodes.filter((n) => n.selected);
      if (key === 'c') {
        copyNodeList(selected);
      } else if (key === 'x') {
        event.preventDefault();
        cut(selected);
      } else if (key === 'v') {
        event.preventDefault();
        paste();
      } else if (key === 'z' && !event.shiftKey) {
        event.preventDefault();
        undo();
      } else if (key === 'y' || (key === 'z' && event.shiftKey)) {
        event.preventDefault();
        redo();
      } else if (key === 'a') {
        event.preventDefault();
        selectAll();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [doc.nodes, copyNodeList, paste, cut, undo, redo, selectAll]);

  useEffect(() => {
    const onContextMenu = (event: MouseEvent) => {
      if (!isEditableTarget(event.target)) event.preventDefault();
    };
    document.addEventListener('contextmenu', onContextMenu);
    return () => document.removeEventListener('contextmenu', onContextMenu);
  }, []);

  return {
    pointer,
    holdLatest,
    isHoldCandidate,
    updateNode,
    setNodeHeight,
    onNodesChange,
    onEdgesChange,
    onConnect,
    isValidConnection,
    arrangeNodes,
    openMenu,
    closeMenu,
    goTo,
    onNodeDoubleClick,
  };
}
