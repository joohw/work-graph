import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import type { NodeProps } from '@xyflow/react';
import type { KindSpec } from '../../engine/registry';
import type { GraphRecord } from '../../engine/types';
import { loadKindViewComponent } from '../calc/hostRuntime';
import { EMPTY_DOCUMENT, readDocument, serializeDocument, type GraphDocument } from '../graph/store';
import { applyLayout, readLayout, serializeLayout, type LayoutDocument } from '../graph/layoutFile';
import type { EditOptions } from '../graph/history';
import * as api from './api';
import type { GraphInterface, ProjectState } from './api';

const ACTIVE_GRAPH_PREFIX = 'work-graph:graph:';
const SAVE_DELAY_MS = 600;
// The fixed entry graph of a project, like a main function.
export const MAIN_GRAPH = 'main.wg.json';
const DEFAULT_GRAPH = MAIN_GRAPH;

function activeGraphKey(projectPath: string): string {
  return `${ACTIVE_GRAPH_PREFIX}${projectPath}`;
}

function readStoredActiveGraph(projectPath: string): string | null {
  try {
    return localStorage.getItem(activeGraphKey(projectPath));
  } catch {
    return null;
  }
}

function writeStoredActiveGraph(projectPath: string, graphPath: string): void {
  try {
    localStorage.setItem(activeGraphKey(projectPath), graphPath);
  } catch {
    // Ignore storage unavailability; project state in memory still works.
  }
}

function withProjectParam(url: string, projectPath: string): string {
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}project=${encodeURIComponent(projectPath)}`;
}

interface ProjectOptions {
  doc: GraphDocument;
  // Replaces the whole document. The options keep it out of the undo history, or start the history over.
  setDoc: (doc: GraphDocument, options?: EditOptions) => void;
  // Called before the document is replaced by a project document or closed (stops any active run in this window).
  onDocumentReplaced: () => void;
}

export interface Project {
  path: string | null;
  usecase: string | null;
  graphs: string[];
  active: string | null;
  interfaces: GraphInterface[];
  modules: Record<string, GraphRecord>;
  kinds: KindSpec[];
  customComponents: Record<string, ComponentType<NodeProps>>;
  error: string | null;
  open: (path: string, options?: { keepActive?: boolean }) => Promise<ProjectState>;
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
  const [kinds, setKinds] = useState<KindSpec[]>([]);
  const [customComponents, setCustomComponents] = useState<Record<string, ComponentType<NodeProps>>>({});
  const loadedViewsRef = useRef<Map<string, { url: string; component: ComponentType<NodeProps> }>>(new Map());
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
  const transitionSeq = useRef(0);
  const replacedRef = useRef(onDocumentReplaced);
  replacedRef.current = onDocumentReplaced;

  const cancelSave = () => {
    if (saveTimer.current) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
  };

  const fetchKinds = useCallback(async (projectPath: string) => {
    const res = await api.getKinds(projectPath);
    const nextViews = new Map<string, { url: string; component: ComponentType<NodeProps> }>();
    const entries = await Promise.all(
      res.projectKinds
        .filter((info): info is api.ProjectKindInfo & { viewUrl: string } => Boolean(info.viewUrl))
        .map(async (info) => {
          const scopedUrl = withProjectParam(info.viewUrl, projectPath);
          const cached = loadedViewsRef.current.get(info.type);
          if (cached && cached.url === scopedUrl) {
            return [info.type, cached] as const;
          }
          const component = await loadKindViewComponent(info.type, scopedUrl);
          return [info.type, { url: scopedUrl, component }] as const;
        }),
    );
    const nextComponents: Record<string, ComponentType<NodeProps>> = {};
    for (const [type, entry] of entries) {
      nextViews.set(type, entry);
      nextComponents[type] = entry.component;
    }
    return { kinds: res.kinds, nextViews, nextComponents };
  }, []);

  // Inputs/outputs and full module ASTs of every graph in the project. Refreshed when files change or are saved.
  const refreshInterfaces = useCallback(async (projectPath: string) => {
    try {
      const [ifaces, all] = await Promise.all([api.getInterfaces(projectPath), api.getProjectGraphs(projectPath)]);
      if (pathRef.current !== projectPath) return;
      setInterfaces(ifaces.graphs);
      setModules(all.graphs);
    } catch {
      // Keep the last known interfaces and modules when the project is not readable right now.
    }
  }, []);

  // Refreshes available node kinds and dynamically loads any custom view.tsx modules for the open project.
  const refreshKinds = useCallback(
    async (projectPath: string) => {
      try {
        const loaded = await fetchKinds(projectPath);
        if (pathRef.current !== projectPath) return;
        loadedViewsRef.current = loaded.nextViews;
        setKinds(loaded.kinds);
        setCustomComponents(loaded.nextComponents);
      } catch {
        // Keep the last known kinds when the server is temporarily unreachable.
      }
    },
    [fetchKinds],
  );

  // Writes the active graph now if it has unsaved changes.
  const saveNow = useCallback(async () => {
    const project = pathRef.current;
    const target = activeRef.current;
    if (!project || !target || savedPath.current !== target) return;
    const snapshot = snapshotOf(docRef.current);
    const text = JSON.stringify(snapshot);
    if (text === savedText.current) return;
    cancelSave();
    await api.saveGraph(project, target, snapshot.document, snapshot.layout);
    if (pathRef.current === project && savedPath.current === target) savedText.current = text;
    setModules((prev) => ({
      ...prev,
      [target]: { nodes: snapshot.document.nodes, edges: snapshot.document.edges },
    }));
  }, []);

  // Loads one graph file. Without force, it never clobbers unsaved local edits.
  const loadGraph = useCallback(
    async (projectPath: string, graphPath: string, force: boolean) => {
      const state = await api.readGraph(graphPath, projectPath);
      if (pathRef.current !== projectPath) return;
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
    async (nextPath: string, options?: { keepActive?: boolean }): Promise<ProjectState> => {
      const seq = ++transitionSeq.current;
      try {
        await saveNow();
        const state = await api.openProject(nextPath);
        if (!state.path) throw new Error('后端没有返回项目路径');
        if (seq !== transitionSeq.current) return state;

        if (state.graphs.length === 0) {
          const base = EMPTY_DOCUMENT;
          const snapshot = snapshotOf(base);
          await api.saveGraph(state.path, DEFAULT_GRAPH, snapshot.document, snapshot.layout);
          if (seq !== transitionSeq.current) return state;
          const [refreshed, ifaces, all, loadedKinds] = await Promise.all([
            api.getProject(state.path),
            api.getInterfaces(state.path),
            api.getProjectGraphs(state.path),
            fetchKinds(state.path),
          ]);
          if (seq !== transitionSeq.current) return refreshed;
          pathRef.current = state.path;
          loadedViewsRef.current = loadedKinds.nextViews;
          savedPath.current = DEFAULT_GRAPH;
          savedText.current = JSON.stringify(snapshot);
          replacedRef.current();
          setPath(state.path);
          setUsecase(refreshed.usecase);
          setGraphs(refreshed.graphs);
          setInterfaces(ifaces.graphs);
          setModules(all.graphs);
          setKinds(loadedKinds.kinds);
          setCustomComponents(loadedKinds.nextComponents);
          setError(null);
          setDoc(base, { track: 'reset' });
          setActive(DEFAULT_GRAPH);
          return refreshed;
        }

        // Load kinds, interfaces, and the target graph before rendering so React Flow mounts every node with its
        // final handles and never drops edges against temporary UnknownNode/empty-interface placeholders.
        const stored = readStoredActiveGraph(state.path);
        const preferred = options?.keepActive ? stored : MAIN_GRAPH;
        const target = preferred && state.graphs.includes(preferred) ? preferred : state.graphs[0];
        const [ifaces, all, loadedKinds, graphFile] = await Promise.all([
          api.getInterfaces(state.path),
          api.getProjectGraphs(state.path),
          fetchKinds(state.path),
          api.readGraph(target, state.path),
        ]);
        if (seq !== transitionSeq.current) return state;

        const incoming = applyLayout(readDocument(graphFile.document), readLayout(graphFile.layout));
        const incomingText = textOf(incoming);
        pathRef.current = state.path;
        loadedViewsRef.current = loadedKinds.nextViews;
        savedPath.current = target;
        savedText.current = incomingText;
        replacedRef.current();
        setPath(state.path);
        setUsecase(state.usecase);
        setGraphs(state.graphs);
        setInterfaces(ifaces.graphs);
        setModules(all.graphs);
        setKinds(loadedKinds.kinds);
        setCustomComponents(loadedKinds.nextComponents);
        setError(null);
        setDoc(incoming, { track: 'reset' });
        setActive(target);
        return state;
      } catch (err) {
        if (seq === transitionSeq.current) setError(message(err));
        throw err;
      }
    },
    [fetchKinds, saveNow, setDoc],
  );

  // Detaches this browser tab from the current project without closing the project on the backend for other tabs.
  const close = useCallback(async () => {
    const seq = ++transitionSeq.current;
    try {
      await saveNow();
    } catch (err) {
      setError(message(err));
    }
    if (seq !== transitionSeq.current) return;
    cancelSave();
    replacedRef.current();
    pathRef.current = null;
    setPath(null);
    setUsecase(null);
    setGraphs([]);
    setActive(null);
    setInterfaces([]);
    setModules({});
    setKinds([]);
    loadedViewsRef.current.clear();
    setCustomComponents({});
    savedPath.current = null;
    savedText.current = null;
    setDoc(EMPTY_DOCUMENT, { track: 'reset' });
  }, [saveNow, setDoc]);

  const selectGraph = useCallback(
    async (graphPath: string) => {
      const project = pathRef.current;
      if (!project || graphPath === activeRef.current) return;
      try {
        await saveNow();
        await Promise.all([refreshInterfaces(project), refreshKinds(project)]);
        await loadGraph(project, graphPath, true);
        if (pathRef.current !== project) return;
        setActive(graphPath);
        setError(null);
      } catch (err) {
        setError(message(err));
      }
    },
    [loadGraph, refreshInterfaces, refreshKinds, saveNow],
  );

  const createGraph = useCallback(
    async (name: string) => {
      const project = pathRef.current;
      if (!project) return;
      const clean = name.trim().replace(/^[\\/]+/, '');
      if (!clean) return;
      const graphPath = clean.endsWith('.wg.json') ? clean : `${clean}.wg.json`;
      try {
        await saveNow();
        await api.saveGraph(project, graphPath, EMPTY_DOCUMENT);
        const state = await api.getProject(project);
        if (pathRef.current !== project) return;
        setGraphs(state.graphs);
        await loadGraph(project, graphPath, true);
        if (pathRef.current !== project) return;
        setActive(graphPath);
        await refreshInterfaces(project);
        setError(null);
      } catch (err) {
        setError(message(err));
      }
    },
    [loadGraph, refreshInterfaces, saveNow],
  );

  const deleteGraph = useCallback(
    async (graphPath: string) => {
      const project = pathRef.current;
      if (!project) return;
      try {
        await api.deleteGraph(graphPath, project);
        const state = await api.getProject(project);
        if (pathRef.current !== project) return;
        setGraphs(state.graphs);
        await refreshInterfaces(project);
        if (activeRef.current === graphPath) {
          const next = state.graphs[0] ?? null;
          setActive(next);
          if (next) await loadGraph(project, next, true);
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
    [loadGraph, refreshInterfaces],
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
          if (pathRef.current === project && savedPath.current === active) savedText.current = text;
          setError(null);
          void refreshInterfaces(project);
        })
        .catch((err) => setError(message(err)));
    }, SAVE_DELAY_MS);
    return () => {
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
    };
  }, [doc, path, active, refreshInterfaces]);

  // Live reload: the backend announces file and kind changes over SSE for this project only; local unsaved edits are never clobbered.
  useEffect(() => {
    if (!path) return;
    const project = path;
    const source = new EventSource(`/api/project/events?project=${encodeURIComponent(project)}`);
    source.onmessage = (event) => {
      const changed = typeof event.data === 'string' ? event.data : '';
      if (changed === '__kinds__') {
        void refreshKinds(project);
        return;
      }
      api
        .getProject(project)
        .then((state) => {
          if (pathRef.current === project) setGraphs(state.graphs);
        })
        .catch(() => {});
      void refreshInterfaces(project);
      const target = activeRef.current;
      if (!target || (changed && changed !== target)) return;
      loadGraph(project, target, false).catch(() => {
        // A file that cannot be read now is picked up on the next change.
      });
    };
    return () => source.close();
  }, [path, loadGraph, refreshInterfaces, refreshKinds]);

  // Remember the active graph per project so reopening that project lands on the same tab.
  useEffect(() => {
    if (path && active) writeStoredActiveGraph(path, active);
  }, [path, active]);

  return {
    path,
    usecase,
    graphs,
    active,
    interfaces,
    modules,
    kinds,
    customComponents,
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
