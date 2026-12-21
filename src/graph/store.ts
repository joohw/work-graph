import { useEffect, useRef, useState } from 'react';
import type { Edge, Node } from '@xyflow/react';

export interface GraphDocument {
  nodes: Node[];
  edges: Edge[];
}

const STORAGE_KEY = 'work-graph:document';

export const initialDocument: GraphDocument = {
  // Data flows left to right: input handles on the left, output handles on the right.
  nodes: [
    { id: 'client', position: { x: 0, y: 80 }, data: { label: 'Client' }, sourcePosition: 'right', targetPosition: 'left' },
    { id: 'gateway', position: { x: 220, y: 80 }, data: { label: 'Gateway' }, sourcePosition: 'right', targetPosition: 'left' },
    { id: 'router', position: { x: 440, y: 80 }, data: { label: 'Router' }, sourcePosition: 'right', targetPosition: 'left' },
    { id: 'upstream', position: { x: 660, y: 80 }, data: { label: 'Upstream' }, sourcePosition: 'right', targetPosition: 'left' },
  ] as Node[],
  edges: [
    { id: 'e-client-gateway', source: 'client', target: 'gateway', animated: true },
    { id: 'e-gateway-router', source: 'gateway', target: 'router', animated: true },
    { id: 'e-router-upstream', source: 'router', target: 'upstream', animated: true },
  ],
};

function load(): GraphDocument | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as GraphDocument) : null;
  } catch {
    return null;
  }
}

// Editable document shared across windows of the same origin.
// Local changes are written to localStorage; changes from other windows are applied on the 'storage' event.
export function useSharedDocument(fallback: GraphDocument) {
  const [doc, setDoc] = useState<GraphDocument>(() => load() ?? fallback);
  const skipWrite = useRef(false);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY || !event.newValue) return;
      skipWrite.current = true;
      setDoc(JSON.parse(event.newValue) as GraphDocument);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useEffect(() => {
    if (skipWrite.current) {
      skipWrite.current = false;
      return;
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(doc));
  }, [doc]);

  return [doc, setDoc] as const;
}

// Read-only view of the shared document; it follows changes made in other windows.
export function useStoredDocument(fallback: GraphDocument): GraphDocument {
  const [doc, setDoc] = useState<GraphDocument>(() => load() ?? fallback);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY && event.newValue) setDoc(JSON.parse(event.newValue) as GraphDocument);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  return doc;
}
