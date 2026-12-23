import { useEffect, useRef, useState } from 'react';
import type { Edge, Node } from '@xyflow/react';
import { applyLayout, emptyLayout, readLayout, serializeLayout } from './layoutFile';
import { translate } from '../i18n';

// File identity and the current document version. A change to the format bumps the version.
export const FORMAT_NAME = 'work-graph';
export const FORMAT_VERSION = 1;

export interface GraphDocument {
  format: typeof FORMAT_NAME;
  version: number;
  nodes: Node[];
  edges: Edge[];
}

const STORAGE_KEY = 'work-graph:document';

// Only these fields are saved. Selection, measured sizes, and drag state are runtime state. Positions are not saved here:
// they are the layout, saved to their own file (see layoutFile.ts).
const NODE_FIELDS = ['id', 'type', 'data', 'sourcePosition', 'targetPosition'];
const EDGE_FIELDS = ['id', 'source', 'target', 'sourceHandle', 'targetHandle', 'animated', 'data'];

export const EMPTY_DOCUMENT: GraphDocument = {
  format: FORMAT_NAME,
  version: FORMAT_VERSION,
  nodes: [],
  edges: [],
};

export const initialDocument: GraphDocument = {
  format: FORMAT_NAME,
  version: FORMAT_VERSION,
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

function pick(item: object, fields: readonly string[]): Record<string, unknown> {
  const source = item as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of fields) {
    const value = source[key];
    if (value !== undefined && value !== null) out[key] = value;
  }
  return out;
}

// A graph level in a file. A cluster's inside is a level too, so it is saved the same way.
function serializeLevel(nodes: Node[], edges: Edge[]): { nodes: Node[]; edges: Edge[] } {
  return {
    nodes: nodes.map((n) => {
      const picked = pick(n, NODE_FIELDS) as unknown as Node;
      const inside = (n.data as { graph?: { nodes?: Node[]; edges?: Edge[] } } | undefined)?.graph;
      if (!Array.isArray(inside?.nodes) || !Array.isArray(inside?.edges)) return picked;
      return { ...picked, data: { ...picked.data, graph: serializeLevel(inside.nodes, inside.edges) } };
    }),
    edges: edges.map((e) => pick(e, EDGE_FIELDS) as unknown as Edge),
  };
}

// The document as it is saved to a file and to localStorage.
export function serializeDocument(doc: GraphDocument): GraphDocument {
  return { format: FORMAT_NAME, version: FORMAT_VERSION, ...serializeLevel(doc.nodes, doc.edges) };
}

// Checks a parsed file or autosave. Only the current version is accepted; other versions are refused.
export function readDocument(raw: unknown): GraphDocument {
  if (typeof raw !== 'object' || raw === null) throw new Error(translate('error.graphInvalidDocument'));
  const file = raw as Partial<Record<keyof GraphDocument, unknown>>;
  if (file.format !== FORMAT_NAME) throw new Error(translate('error.graphNotWorkGraph'));
  if (!Array.isArray(file.nodes) || !Array.isArray(file.edges)) throw new Error(translate('error.graphInvalidDocument'));
  if (file.version !== FORMAT_VERSION) {
    throw new Error(translate('error.graphUnsupportedVersion', { version: String(file.version), supported: FORMAT_VERSION }));
  }
  return { format: FORMAT_NAME, version: FORMAT_VERSION, nodes: file.nodes as Node[], edges: file.edges as Edge[] };
}

export function parseDocument(text: string): GraphDocument {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error(translate('error.graphInvalidJson'));
  }
  return applyLayout(readDocument(raw), emptyLayout());
}

// Saves the document as a .wg.json file download.
export function downloadDocument(doc: GraphDocument, name = 'work-graph.wg.json') {
  const blob = new Blob([JSON.stringify(serializeDocument(doc), null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 0);
}

// The local copy keeps the graph and its layout together, so a reload shows the same canvas.
function snapshotText(doc: GraphDocument): string {
  return JSON.stringify({ document: serializeDocument(doc), layout: serializeLayout(doc) });
}

function readSnapshot(text: string): GraphDocument {
  const raw = JSON.parse(text) as { document?: unknown; layout?: unknown };
  // A copy saved before the layout had its own file carries the positions inline.
  if (raw.document === undefined) return applyLayout(readDocument(raw), emptyLayout());
  return applyLayout(readDocument(raw.document), readLayout(raw.layout));
}

function loadAutosave(): GraphDocument | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? readSnapshot(raw) : null;
  } catch {
    return null;
  }
}

// Editable document shared across windows of the same origin.
// Local changes are written to localStorage; changes from other windows are applied on the 'storage' event.
export function useSharedDocument(fallback: GraphDocument) {
  const [doc, setDoc] = useState<GraphDocument>(() => loadAutosave() ?? fallback);
  const skipWrite = useRef(false);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== STORAGE_KEY || !event.newValue) return;
      try {
        const next = readSnapshot(event.newValue);
        skipWrite.current = true;
        setDoc(next);
      } catch {
        // Another window wrote something this version cannot read; keep the current document.
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  useEffect(() => {
    if (skipWrite.current) {
      skipWrite.current = false;
      return;
    }
    localStorage.setItem(STORAGE_KEY, snapshotText(doc));
  }, [doc]);

  return [doc, setDoc] as const;
}
