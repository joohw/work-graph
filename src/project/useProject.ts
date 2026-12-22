import { useCallback, useEffect, useRef, useState } from 'react';
import type { GraphRecord } from '../../engine/types';
import {
  FORMAT_NAME,
  FORMAT_VERSION,
  readDocument,
  serializeDocument,
  type GraphDocument,
} from '../graph/store';
import { applyLayout, readLayout, serializeLayout, type LayoutDocument } from '../graph/layoutFile';
import type { EditOptions } from '../graph/history';
import * as api from './api';
import type { GraphInterface } from './api';

const LAST_PROJECT_KEY = 'work-graph:project';
const ACTIVE_GRAPH_KEY = 'work-graph:graph';
const SAVE_DELAY_MS = 600;
// The fixed entry graph of a project, like a main function.
export const MAIN_GRAPH = 'main.wg.json';
const DEFAULT_GRAPH = MAIN_GRAPH;

const EMPTY_DOCUMENT: GraphDocument = {
  format: FORMAT_NAME,
  version: FORMAT_VERSION,
  nodes: [],
  edges: [],
};

interface ProjectOptions {
  doc: GraphDocument;
  // Replaces the whole document. The options keep it out of the undo history, or start the history over.
  setDoc: (doc: GraphDocument, options?: EditOptions) => void;
  // Called before the document is replaced by a project document (stops a run, clears results).
  onDocumentReplaced: () => void;
}

export interface Project {
  path: string | null;
  usecase: string | null;
  graphs: string[];
  active: string | null;
  interfaces: GraphInterface[];
  modules: Record<string, GraphRecord>;
  error: string | null;
  open: (path: string, options?: { keepActive?: boolean }) => Promise<void>;
  close: () => Promise<void>;
  pick: () => Promise<string | null>;
  selectGraph: (path: string) => Promise<void>;
  createGraph: (name: string) => Promise<void>;
  deleteGraph: (path: string) => Promise<void>;
  clearError: () => void;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// A graph is two files: the graph itself and its layout. Both are saved together; the backend writes only the one that changed.
interface Snapshot {
  document: GraphDocument;
  layout: LayoutDocument;
}

function snapshotOf(doc: GraphDocument): Snapshot {
  return { document: serializeDocument(doc), layout: serializeLayout(doc) };
}

function textOf(doc: GraphDocument): string {
  return JSON.stringify(snapshotOf(doc));
}

// Binds the editor document to a project folder on the backend: every graph is one file under the
// folder, edits autosave to the active file, and file changes on disk are reloaded.
export function useProject({ doc, setDoc, onDocumentReplaced }: ProjectOptions): Project {
  const [path, setPath] = useState<string | null>(null);
  const [usecase, setUsecase] = useState<string | null>(null);
  const [graphs, setGraphs] = useState<string[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [interfaces, setInterfaces] = useState<GraphInterface[]>([]);
  const [modules, setModules] = useState<Record<string, GraphRecord>>({});
  const [error, setError] = useState<string | null>(null);
  const docRef = useRef(doc);
  docRef.current = doc;
  const activeRef = useRef(active);
  activeRef.current = active;
  const pathRef = useRef(path);
  pathRef.current = path;
  // The file that savedText describes: the document was loaded from it or last written to it.
  // Only this file may receive the document, so a graph switch in progress cannot write one graph into another.
  const savedPath = useRef<string | null>(null);
  // Serialized form of that file on disk; skips redundant saves.
  const savedText = useRef<string | null>(null);
  const saveTimer = useRef<number | null>(null);
  const replacedRef = useRef(onDocumentReplaced);
  replacedRef.current = onDocumentReplaced;

  const cancelSave = () => {
    if (saveTimer.current) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
  };

  // Inputs/outputs and full module ASTs of every graph in the project. Refreshed when files change or are saved.
  const refreshInterfaces = useCallback(async () => {
    try {
      const [ifaces, all] = await Promise.all([api.getInterfaces(), api.getProjectGraphs()]);
      setInterfaces(ifaces.graphs);
      setModules(all.graphs);
    } catch {
      // Keep the last known interfaces and modules when the project is not readable right now.
    }
  }, []);

  // Writes the active graph now if it has unsaved changes.
  const saveNow = useCallback(async () => {
    const target = activeRef.current;
    if (!target || savedPath.current !== target) return;
    const snapshot = snapshotOf(docRef.current);
    const text = JSON.stringify(snapshot);
    if (text === savedText.current) return;
    cancelSave();
    await api.saveGraph(pathRef.current ?? '', target, snapshot.document, snapshot.layout);
    if (savedPath.current === target) savedText.current = text;
    setModules((prev) => ({
      ...prev,
      [target]: { nodes: snapshot.document.nodes, edges: snapshot.document.edges },
    }));
  }, []);

  // Loads one graph file. Without force, it never clobbers unsaved local edits.
  const loadGraph = useCallback(
    async (graphPath: string, force: boolean) => {
      const state = await api.readGraph(graphPath);
      const incoming = applyLayout(readDocument(state.document), readLayout(state.layout));
      const incomingText = textOf(incoming);
      if (!force) {
        if (incomingText === savedText.current) return;
        if (savedPath.current !== graphPath || textOf(docRef.current) !== savedText.current) return;
      }
      savedPath.current = graphPath;
      savedText.current = incomingText;
      replacedRef.current();
      setDoc(incoming, { track: 'reset' });
    },
    [setDoc],
  );

  const open = useCallback(
    async (nextPath: string, options?: { keepActive?: boolean }) => {
      try {
        const state = await api.openProject(nextPath);
        if (!state.path) throw new Error('后端没有返回项目路径');
        setPath(state.path);
        setUsecase(state.usecase);
        localStorage.setItem(LAST_PROJECT_KEY, state.path);
        setError(null);

        if (state.graphs.length === 0) {
          // Empty project: the current graph becomes main.wg.json.
          const snapshot = snapshotOf(docRef.current);
          await api.saveGraph(state.path, DEFAULT_GRAPH, snapshot.document, snapshot.layout);
          const refreshed = await api.getProject();
          setGraphs(refreshed.graphs);
          savedPath.current = DEFAULT_GRAPH;
          savedText.current = JSON.stringify(snapshot);
          setActive(DEFAULT_GRAPH);
          await refreshInterfaces();
          return;
        }

        setGraphs(state.graphs);
        // The main graph is the entry point; a reload keeps the graph that was open.
        const stored = localStorage.getItem(ACTIVE_GRAPH_KEY);
        const preferred = options?.keepActive ? (activeRef.current ?? stored) : MAIN_GRAPH;
        const target = preferred && state.graphs.includes(preferred) ? preferred : state.graphs[0];
        await loadGraph(target, true);
        setActive(target);
        await refreshInterfaces();
      } catch (err) {
        setError(message(err));
        throw err;
      }
    },
    [loadGraph, refreshInterfaces, saveNow],
  );

  const close = useCallback(async () => {
    try {
      await saveNow();
    } catch (err) {
      setError(message(err));
    }
    try {
      await api.closeProject();
    } catch (err) {
      setError(message(err));
    }
    setPath(null);
    setUsecase(null);
    setGraphs([]);
    setActive(null);
    setInterfaces([]);
    setModules({});
    savedPath.current = null;
    savedText.current = null;
    localStorage.removeItem(LAST_PROJECT_KEY);
    setDoc(docRef.current, { track: 'reset' });
  }, [saveNow, setDoc]);

  const selectGraph = useCallback(
    async (graphPath: string) => {
      if (graphPath === activeRef.current) return;
      try {
        await saveNow();
        await loadGraph(graphPath, true);
        setActive(graphPath);
        void refreshInterfaces();
        setError(null);
      } catch (err) {
        setError(message(err));
      }
    },
    [loadGraph, saveNow],
  );

  const createGraph = useCallback(
    async (name: string) => {
      const clean = name.trim().replace(/^[\\/]+/, '');
      if (!clean) return;
      const graphPath = clean.endsWith('.wg.json') ? clean : `${clean}.wg.json`;
      try {
        await saveNow();
        await api.saveGraph(pathRef.current ?? '', graphPath, EMPTY_DOCUMENT);
        const state = await api.getProject();
        setGraphs(state.graphs);
        await loadGraph(graphPath, true);
        setActive(graphPath);
        await refreshInterfaces();
        setError(null);
      } catch (err) {
        setError(message(err));
      }
    },
    [loadGraph, saveNow],
  );

  const deleteGraph = useCallback(
    async (graphPath: string) => {
      try {
        await api.deleteGraph(graphPath);
        const state = await api.getProject();
        setGraphs(state.graphs);
        await refreshInterfaces();
        if (activeRef.current === graphPath) {
          const next = state.graphs[0] ?? null;
          setActive(next);
          if (next) await loadGraph(next, true);
          else {
            savedPath.current = null;
            savedText.current = null;
          }
        }
        setError(null);
      } catch (err) {
        setError(message(err));
      }
    },
    [loadGraph],
  );

  const pick = useCallback(async () => {
    const result = await api.pickFolder();
    return result.path;
  }, []);

  const clearError = useCallback(() => setError(null), []);

  // Autosave: debounced write of the graph and its layout to the active file. The file and the content are taken from
  // the same render, and only when the document was loaded from that file.
  useEffect(() => {
    if (!path || !active || savedPath.current !== active) return;
    const snapshot = snapshotOf(doc);
    const text = JSON.stringify(snapshot);
    if (text === savedText.current) return;
    cancelSave();
    const project = path;
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null;
      api
        .saveGraph(project, active, snapshot.document, snapshot.layout)
        .then(() => {
          if (savedPath.current === active) savedText.current = text;
          setError(null);
          void refreshInterfaces();
        })
        .catch((err) => setError(message(err)));
    }, SAVE_DELAY_MS);
    return () => {
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
    };
  }, [doc, path, active, refreshInterfaces]);

  // Live reload: the backend announces file changes over SSE; local unsaved edits are never clobbered.
  useEffect(() => {
    if (!path) return;
    const source = new EventSource('/api/project/events');
    source.onmessage = (event) => {
      api
        .getProject()
        .then((state) => setGraphs(state.graphs))
        .catch(() => {});
      void refreshInterfaces();
      const changed = typeof event.data === 'string' ? event.data : '';
      const target = activeRef.current;
      if (!target || (changed && changed !== target)) return;
      loadGraph(target, false).catch(() => {
        // A file that cannot be read now is picked up on the next change.
      });
    };
    return () => source.close();
  }, [path, loadGraph, refreshInterfaces]);

  // Remember the active graph so a reload lands on the same one.
  useEffect(() => {
    if (active) localStorage.setItem(ACTIVE_GRAPH_KEY, active);
    else localStorage.removeItem(ACTIVE_GRAPH_KEY);
  }, [active]);

  // Restore the last project on start.
  useEffect(() => {
    const saved = localStorage.getItem(LAST_PROJECT_KEY);
    if (!saved) return;
    open(saved, { keepActive: true }).catch(() => localStorage.removeItem(LAST_PROJECT_KEY));
  }, [open]);

  return {
    path,
    usecase,
    graphs,
    active,
    interfaces,
    modules,
    error,
    open,
    close,
    pick,
    selectGraph,
    createGraph,
    deleteGraph,
    clearError,
  };
}
