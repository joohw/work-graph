import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import type { NodeProps } from '@xyflow/react';
import type { KindSpec } from '../../engine/registry';
import type { GraphRecord } from '../../engine/types';
import { loadKindViewComponent } from '../calc/hostRuntime';
import type { PersistentRun } from '../calc/api';
import { EMPTY_DOCUMENT, readDocument, serializeDocument, type GraphDocument } from '../graph/store';
import { applyLayout, readLayout, serializeLayout, type LayoutDocument } from '../graph/layoutFile';
import type { EditOptions } from '../graph/history';
import * as api from './api';
import type { GraphInterface, LeaseSnapshot, LeaseSseEvent, ProjectMeta, ProjectState, ProjectTarget } from './api';
import { getClientId } from './client';
import { translate } from '../i18n';

const ACTIVE_GRAPH_PREFIX = 'work-graph:graph:';
const SAVE_DELAY_MS = 300;
// The fixed entry graph of a project, like a main function.
export const MAIN_GRAPH = 'main.wg.json';
const DEFAULT_GRAPH = MAIN_GRAPH;

export function projectTargetKey(target: ProjectTarget | null): string | null {
  if (!target) return null;
  return target.kind === 'managed' ? `managed:${target.id}` : `path:${target.path}`;
}

function sameTarget(a: ProjectTarget | null, b: ProjectTarget | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  return a.kind === 'managed' && b.kind === 'managed' ? a.id === b.id : a.kind === 'path' && b.kind === 'path' && a.path === b.path;
}

function readStoredActiveGraph(storageKey: string): string | null {
  try {
    return localStorage.getItem(`${ACTIVE_GRAPH_PREFIX}${storageKey}`);
  } catch {
    return null;
  }
}

function writeStoredActiveGraph(storageKey: string, graphPath: string): void {
  try {
    localStorage.setItem(`${ACTIVE_GRAPH_PREFIX}${storageKey}`, graphPath);
  } catch {
    // Ignore storage unavailability; project state in memory still works.
  }
}

export type ProjectRunSseEvent =
  | { type: 'run.started'; run: PersistentRun }
  | { type: 'run.finished'; run: PersistentRun }
  | { type: 'runs.cleared'; graphPath: string; clearedAt: number }
  | { type: 'project.mode'; mode: api.ProjectMode };

interface ProjectOptions {
  doc: GraphDocument;
  // Replaces the whole document. The options keep it out of the undo history, or start the history over.
  setDoc: (doc: GraphDocument, options?: EditOptions) => void;
  // Called before the document is replaced by a project document or closed (stops any active run in this window).
  onDocumentReplaced: (opts?: { remote?: boolean }) => void;
  // Called when the backend broadcasts run start or result-clear events over the project SSE stream.
  onRemoteRunEvent?: (event: ProjectRunSseEvent) => void;
}

export interface Project {
  target: ProjectTarget | null;
  meta: ProjectMeta | null;
  path: string | null;
  usecase: string | null;
  readOnly: boolean;
  lease: LeaseSnapshot | null;
  isLeaseHolder: boolean;
  isLeaseReadOnly: boolean;
  graphs: string[];
  active: string | null;
  interfaces: GraphInterface[];
  modules: Record<string, GraphRecord>;
  kinds: KindSpec[];
  customComponents: Record<string, ComponentType<NodeProps>>;
  secretKeys: string[];
  mode: api.ProjectMode;
  error: string | null;
  openManaged: (id: string, options?: { keepActive?: boolean }) => Promise<ProjectState>;
  open: (path: string, options?: { keepActive?: boolean }) => Promise<ProjectState>;
  close: () => Promise<void>;
  selectGraph: (path: string) => Promise<void>;
  createGraph: (name: string) => Promise<void>;
  deleteGraph: (path: string) => Promise<void>;
  saveNow: (docOverride?: GraphDocument) => Promise<void>;
  setMode: (mode: api.ProjectMode, graphOverride?: GraphRecord) => Promise<{ mode: api.ProjectMode; run?: PersistentRun }>;
  refreshSecrets: () => Promise<void>;
  setSecret: (key: string, value: string) => Promise<void>;
  removeSecret: (key: string) => Promise<void>;
  renameProject: (name: string) => Promise<void>;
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

// Binds the editor document to a backend-managed project (or read-only example): every graph is one file under the
// project, edits autosave to the active file, and backend file/kind changes reload over SSE.
export function useProject({ doc, setDoc, onDocumentReplaced, onRemoteRunEvent }: ProjectOptions): Project {
  const myClientId = getClientId();
  const [target, setTarget] = useState<ProjectTarget | null>(null);
  const [meta, setMeta] = useState<ProjectMeta | null>(null);
  const [path, setPath] = useState<string | null>(null);
  const [usecase, setUsecase] = useState<string | null>(null);
  const [readOnly, setReadOnly] = useState(false);
  const [lease, setLease] = useState<LeaseSnapshot | null>(null);
  const [graphs, setGraphs] = useState<string[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [interfaces, setInterfaces] = useState<GraphInterface[]>([]);
  const [modules, setModules] = useState<Record<string, GraphRecord>>({});
  const [kinds, setKinds] = useState<KindSpec[]>([]);
  const [customComponents, setCustomComponents] = useState<Record<string, ComponentType<NodeProps>>>({});
  const [secretKeys, setSecretKeys] = useState<string[]>([]);
  const [mode, setModeState] = useState<api.ProjectMode>('edit');
  const loadedViewsRef = useRef<Map<string, { url: string; component: ComponentType<NodeProps> }>>(new Map());
  const [error, setError] = useState<string | null>(null);

  const isManaged = target?.kind === 'managed';
  const isLeaseHolder = !isManaged || lease?.holder?.clientId === myClientId;
  const isLeaseReadOnly = Boolean(isManaged && lease?.holder?.clientId !== myClientId);

  const docRef = useRef(doc);
  docRef.current = doc;
  const activeRef = useRef(active);
  activeRef.current = active;
  const targetRef = useRef<ProjectTarget | null>(target);
  targetRef.current = target;
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const isLeaseHolderRef = useRef(isLeaseHolder);
  isLeaseHolderRef.current = isLeaseHolder;
  const isLeaseReadOnlyRef = useRef(isLeaseReadOnly);
  isLeaseReadOnlyRef.current = isLeaseReadOnly;
  // The file that savedText describes: the document was loaded from it or last written to it.
  // Only this file may receive the document, so a graph switch in progress cannot write one graph into another.
  const savedPath = useRef<string | null>(null);
  // Serialized form of that file on disk; skips redundant saves.
  const savedText = useRef<string | null>(null);
  const saveTimer = useRef<number | null>(null);
  const transitionSeq = useRef(0);
  const replacedRef = useRef(onDocumentReplaced);
  replacedRef.current = onDocumentReplaced;
  const remoteRunRef = useRef(onRemoteRunEvent);
  remoteRunRef.current = onRemoteRunEvent;

  const cancelSave = () => {
    if (saveTimer.current) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
  };

  const fetchKinds = useCallback(async (projectTarget: ProjectTarget) => {
    const res = await api.getKinds(projectTarget);
    const nextViews = new Map<string, { url: string; component: ComponentType<NodeProps> }>();
    const entries = await Promise.all(
      res.projectKinds
        .filter((info): info is api.ProjectKindInfo & { viewUrl: string } => Boolean(info.viewUrl))
        .map(async (info) => {
          const scopedUrl = api.kindViewUrl(info.viewUrl, projectTarget);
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
  const refreshInterfaces = useCallback(async (projectTarget: ProjectTarget) => {
    try {
      const [ifaces, all] = await Promise.all([api.getInterfaces(projectTarget), api.getProjectGraphs(projectTarget)]);
      if (!sameTarget(targetRef.current, projectTarget)) return;
      setInterfaces(ifaces.graphs);
      setModules(all.graphs);
    } catch {
      // Keep the last known interfaces and modules when the project is not readable right now.
    }
  }, []);

  // Refreshes available node kinds and dynamically loads any custom view.tsx modules for the open project.
  const refreshKinds = useCallback(
    async (projectTarget: ProjectTarget) => {
      try {
        const loaded = await fetchKinds(projectTarget);
        if (!sameTarget(targetRef.current, projectTarget)) return;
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
  const saveNow = useCallback(async (docOverride?: GraphDocument) => {
    const projectTarget = targetRef.current;
    const graphTarget = activeRef.current;
    if (
      readOnlyRef.current ||
      isLeaseReadOnlyRef.current ||
      !projectTarget ||
      !graphTarget ||
      savedPath.current !== graphTarget
    ) {
      return;
    }
    const snapshot = snapshotOf(docOverride ?? docRef.current);
    const text = JSON.stringify(snapshot);
    if (text === savedText.current) return;
    cancelSave();
    await api.saveGraph(projectTarget, graphTarget, snapshot.document, snapshot.layout);
    if (sameTarget(targetRef.current, projectTarget) && savedPath.current === graphTarget) savedText.current = text;
    setModules((prev) => ({
      ...prev,
      [graphTarget]: { nodes: snapshot.document.nodes, edges: snapshot.document.edges },
    }));
  }, []);

  const setMode = useCallback(
    async (
      nextMode: api.ProjectMode,
      graphOverride?: GraphRecord,
    ): Promise<{ mode: api.ProjectMode; run?: PersistentRun }> => {
      const projectTarget = targetRef.current;
      if (!projectTarget || readOnlyRef.current || isLeaseReadOnlyRef.current) return { mode: 'edit' };
      const res = await api.setProjectMode(nextMode, projectTarget, graphOverride);
      if (sameTarget(targetRef.current, projectTarget)) setModeState(res.mode);
      return res;
    },
    [],
  );

  // Loads one graph file. Without force, it never clobbers unsaved local edits.
  const loadGraph = useCallback(
    async (projectTarget: ProjectTarget, graphPath: string, force: boolean) => {
      const state = await api.readGraph(graphPath, projectTarget);
      if (!sameTarget(targetRef.current, projectTarget)) return;
      const incoming = applyLayout(readDocument(state.document), readLayout(state.layout));
      const incomingText = textOf(incoming);
      if (!force) {
        if (incomingText === savedText.current) return;
        if (savedPath.current !== graphPath || textOf(docRef.current) !== savedText.current) return;
      }
      savedPath.current = graphPath;
      savedText.current = incomingText;
      replacedRef.current({ remote: !force });
      setDoc(incoming, { track: 'reset' });
    },
    [setDoc],
  );

  const openTarget = useCallback(
    async (nextTarget: ProjectTarget, options?: { keepActive?: boolean }): Promise<ProjectState> => {
      const seq = ++transitionSeq.current;
      try {
        const prevTarget = targetRef.current;
        const prevWasHolder = isLeaseHolderRef.current;
        await saveNow();
        if (prevTarget?.kind === 'managed' && prevWasHolder && !sameTarget(prevTarget, nextTarget)) {
          await api.releaseLease(prevTarget.id).catch(() => {});
        }
        let state: ProjectState;
        let nextMeta: ProjectMeta | null = null;
        let nextLease: LeaseSnapshot | null = null;
        let canInitWrite = true;
        if (nextTarget.kind === 'managed') {
          const [detail, leaseRes] = await Promise.all([
            api.getManagedProject(nextTarget.id),
            api.acquireLease(nextTarget.id),
          ]);
          state = detail.state;
          nextMeta = detail.project;
          nextLease = leaseRes.lease;
          canInitWrite = leaseRes.granted || leaseRes.lease.holder?.clientId === myClientId;
        } else {
          state = await api.openProject(nextTarget.path);
        }
        if (!state.path) throw new Error(translate('project.backendNoPath'));
        if (seq !== transitionSeq.current) return state;

        const nextReadOnly = state.readOnly === true;
        const nextLeaseHolder = nextTarget.kind !== 'managed' || nextLease?.holder?.clientId === myClientId;
        const nextLeaseReadOnly = nextTarget.kind === 'managed' && !nextLeaseHolder;
        const resolvedTarget: ProjectTarget =
          nextTarget.kind === 'managed' ? nextTarget : { kind: 'path', path: state.path };
        const storageKey = projectTargetKey(resolvedTarget)!;

        if (state.graphs.length === 0) {
          const base = EMPTY_DOCUMENT;
          const snapshot = snapshotOf(base);
          if (!nextReadOnly && canInitWrite) {
            await api.saveGraph(resolvedTarget, DEFAULT_GRAPH, snapshot.document, snapshot.layout);
          }
          if (seq !== transitionSeq.current) return state;
          const [refreshed, ifaces, all, loadedKinds, secretsRes] = await Promise.all([
            api.getProject(resolvedTarget),
            api.getInterfaces(resolvedTarget),
            api.getProjectGraphs(resolvedTarget),
            fetchKinds(resolvedTarget),
            resolvedTarget.kind === 'managed' ? api.listSecrets(resolvedTarget.id) : Promise.resolve({ keys: [] }),
          ]);
          if (seq !== transitionSeq.current) return refreshed;
          targetRef.current = resolvedTarget;
          loadedViewsRef.current = loadedKinds.nextViews;
          savedPath.current = DEFAULT_GRAPH;
          savedText.current = JSON.stringify(snapshot);
          readOnlyRef.current = nextReadOnly;
          isLeaseHolderRef.current = nextLeaseHolder;
          isLeaseReadOnlyRef.current = nextLeaseReadOnly;
          setReadOnly(nextReadOnly);
          setLease(nextLease);
          replacedRef.current();
          setTarget(resolvedTarget);
          setMeta(nextMeta);
          setPath(state.path);
          setUsecase(refreshed.usecase);
          setGraphs(refreshed.graphs);
          setInterfaces(ifaces.graphs);
          setModules(all.graphs);
          setKinds(loadedKinds.kinds);
          setCustomComponents(loadedKinds.nextComponents);
          setSecretKeys(secretsRes.keys);
          if (!nextReadOnly && !nextLeaseReadOnly) {
            setModeState('edit');
            void api.setProjectMode('edit', resolvedTarget).catch(() => {});
          } else if (nextLeaseReadOnly) {
            void api
              .getProjectMode(resolvedTarget)
              .then((res) => {
                if (seq === transitionSeq.current) setModeState(res.mode);
              })
              .catch(() => {
                if (seq === transitionSeq.current) setModeState('edit');
              });
          } else {
            setModeState('edit');
          }
          setError(null);
          setDoc(base, { track: 'reset' });
          setActive(DEFAULT_GRAPH);
          return refreshed;
        }

        // Load kinds, interfaces, secrets, and the target graph before rendering so React Flow mounts every node
        // with its final handles and never drops edges against temporary placeholders.
        const stored = readStoredActiveGraph(storageKey);
        const preferred = options?.keepActive ? stored : MAIN_GRAPH;
        const graphToLoad = preferred && state.graphs.includes(preferred) ? preferred : state.graphs[0];
        const [ifaces, all, loadedKinds, graphFile, secretsRes] = await Promise.all([
          api.getInterfaces(resolvedTarget),
          api.getProjectGraphs(resolvedTarget),
          fetchKinds(resolvedTarget),
          api.readGraph(graphToLoad, resolvedTarget),
          resolvedTarget.kind === 'managed' ? api.listSecrets(resolvedTarget.id) : Promise.resolve({ keys: [] }),
        ]);
        if (seq !== transitionSeq.current) return state;

        const incoming = applyLayout(readDocument(graphFile.document), readLayout(graphFile.layout));
        const incomingText = textOf(incoming);
        targetRef.current = resolvedTarget;
        loadedViewsRef.current = loadedKinds.nextViews;
        savedPath.current = graphToLoad;
        savedText.current = incomingText;
        readOnlyRef.current = nextReadOnly;
        isLeaseHolderRef.current = nextLeaseHolder;
        isLeaseReadOnlyRef.current = nextLeaseReadOnly;
        setReadOnly(nextReadOnly);
        setLease(nextLease);
        if (!nextReadOnly && !nextLeaseReadOnly) {
          setModeState('edit');
          await api.setProjectMode('edit', resolvedTarget).catch(() => {});
        } else if (nextLeaseReadOnly) {
          const modeRes = await api.getProjectMode(resolvedTarget).catch(() => ({ mode: 'edit' as const }));
          if (seq !== transitionSeq.current) return state;
          setModeState(modeRes.mode);
        } else {
          setModeState('edit');
        }
        if (seq !== transitionSeq.current) return state;
        replacedRef.current();
        setTarget(resolvedTarget);
        setMeta(nextMeta);
        setPath(state.path);
        setUsecase(state.usecase);
        setGraphs(state.graphs);
        setInterfaces(ifaces.graphs);
        setModules(all.graphs);
        setKinds(loadedKinds.kinds);
        setCustomComponents(loadedKinds.nextComponents);
        setSecretKeys(secretsRes.keys);
        setError(null);
        setDoc(incoming, { track: 'reset' });
        setActive(graphToLoad);
        return state;
      } catch (err) {
        if (seq === transitionSeq.current) setError(message(err));
        throw err;
      }
    },
    [fetchKinds, saveNow, setDoc],
  );

  const openManaged = useCallback(
    (id: string, options?: { keepActive?: boolean }) => openTarget({ kind: 'managed', id }, options),
    [openTarget],
  );

  const open = useCallback(
    (nextPath: string, options?: { keepActive?: boolean }) => openTarget({ kind: 'path', path: nextPath }, options),
    [openTarget],
  );

  // Detaches this browser tab from the current project without closing the project on the backend for other tabs.
  const close = useCallback(async () => {
    const seq = ++transitionSeq.current;
    const prevTarget = targetRef.current;
    const prevWasHolder = isLeaseHolderRef.current;
    try {
      await saveNow();
    } catch (err) {
      setError(message(err));
    }
    if (prevTarget?.kind === 'managed' && prevWasHolder) {
      await api.releaseLease(prevTarget.id).catch(() => {});
    }
    if (seq !== transitionSeq.current) return;
    cancelSave();
    replacedRef.current();
    targetRef.current = null;
    setTarget(null);
    setMeta(null);
    setPath(null);
    readOnlyRef.current = false;
    isLeaseHolderRef.current = true;
    isLeaseReadOnlyRef.current = false;
    setReadOnly(false);
    setLease(null);
    setUsecase(null);
    setGraphs([]);
    setActive(null);
    setInterfaces([]);
    setModules({});
    setKinds([]);
    loadedViewsRef.current.clear();
    setCustomComponents({});
    setSecretKeys([]);
    savedPath.current = null;
    savedText.current = null;
    setDoc(EMPTY_DOCUMENT, { track: 'reset' });
  }, [saveNow, setDoc]);

  const selectGraph = useCallback(
    async (graphPath: string) => {
      const projectTarget = targetRef.current;
      if (!projectTarget || graphPath === activeRef.current) return;
      try {
        await saveNow();
        await Promise.all([refreshInterfaces(projectTarget), refreshKinds(projectTarget)]);
        await loadGraph(projectTarget, graphPath, true);
        if (!sameTarget(targetRef.current, projectTarget)) return;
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
      const projectTarget = targetRef.current;
      if (!projectTarget || readOnlyRef.current || isLeaseReadOnlyRef.current) return;
      const clean = name.trim().replace(/^[\\/]+/, '');
      if (!clean) return;
      const graphPath = clean.endsWith('.wg.json') ? clean : `${clean}.wg.json`;
      try {
        await saveNow();
        await api.saveGraph(projectTarget, graphPath, EMPTY_DOCUMENT);
        const state = await api.getProject(projectTarget);
        if (!sameTarget(targetRef.current, projectTarget)) return;
        setGraphs(state.graphs);
        await loadGraph(projectTarget, graphPath, true);
        if (!sameTarget(targetRef.current, projectTarget)) return;
        setActive(graphPath);
        await refreshInterfaces(projectTarget);
        setError(null);
      } catch (err) {
        setError(message(err));
      }
    },
    [loadGraph, refreshInterfaces, saveNow],
  );

  const deleteGraph = useCallback(
    async (graphPath: string) => {
      const projectTarget = targetRef.current;
      if (!projectTarget || readOnlyRef.current || isLeaseReadOnlyRef.current) return;
      try {
        await api.deleteGraph(graphPath, projectTarget);
        const state = await api.getProject(projectTarget);
        if (!sameTarget(targetRef.current, projectTarget)) return;
        setGraphs(state.graphs);
        await refreshInterfaces(projectTarget);
        if (activeRef.current === graphPath) {
          const next = state.graphs[0] ?? null;
          setActive(next);
          if (next) await loadGraph(projectTarget, next, true);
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

  const refreshSecrets = useCallback(async () => {
    const projectTarget = targetRef.current;
    if (projectTarget?.kind !== 'managed') return;
    const res = await api.listSecrets(projectTarget.id);
    if (sameTarget(targetRef.current, projectTarget)) setSecretKeys(res.keys);
  }, []);

  const setSecret = useCallback(async (key: string, value: string) => {
    const projectTarget = targetRef.current;
    if (projectTarget?.kind !== 'managed') return;
    const res = await api.setSecrets(projectTarget.id, { [key]: value });
    if (sameTarget(targetRef.current, projectTarget)) setSecretKeys(res.keys);
  }, []);

  const removeSecret = useCallback(async (key: string) => {
    const projectTarget = targetRef.current;
    if (projectTarget?.kind !== 'managed') return;
    const res = await api.deleteSecret(projectTarget.id, key);
    if (sameTarget(targetRef.current, projectTarget)) setSecretKeys(res.keys);
  }, []);

  const renameProject = useCallback(async (name: string) => {
    const projectTarget = targetRef.current;
    if (projectTarget?.kind !== 'managed' || isLeaseReadOnlyRef.current) return;
    const res = await api.updateManagedProject(projectTarget.id, { name });
    if (sameTarget(targetRef.current, projectTarget)) setMeta(res.project);
  }, []);

  const clearError = useCallback(() => setError(null), []);

  // Autosave: debounced write of the graph and its layout to the active file.
  useEffect(() => {
    if (readOnly || isLeaseReadOnly || !target || !active || savedPath.current !== active) return;
    const snapshot = snapshotOf(doc);
    const text = JSON.stringify(snapshot);
    if (text === savedText.current) return;
    cancelSave();
    const projectTarget = target;
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null;
      api
        .saveGraph(projectTarget, active, snapshot.document, snapshot.layout)
        .then(() => {
          if (sameTarget(targetRef.current, projectTarget) && savedPath.current === active) savedText.current = text;
          setError(null);
          void refreshInterfaces(projectTarget);
        })
        .catch((err) => setError(message(err)));
    }, SAVE_DELAY_MS);
    return () => {
      if (saveTimer.current) window.clearTimeout(saveTimer.current);
    };
  }, [doc, target, active, refreshInterfaces, readOnly, isLeaseReadOnly]);

  // Keep active edit lease alive with a 10s heartbeat while this window is host.
  useEffect(() => {
    if (target?.kind !== 'managed' || !isLeaseHolder) return;
    const projectId = target.id;
    const timer = window.setInterval(() => {
      api
        .heartbeatLease(projectId)
        .then((res) => {
          if (targetRef.current?.kind !== 'managed' || targetRef.current.id !== projectId) return;
          const nowHolder = res.lease.holder?.clientId === myClientId;
          if (!nowHolder) cancelSave();
          isLeaseHolderRef.current = nowHolder;
          isLeaseReadOnlyRef.current = !nowHolder;
          setLease(res.lease);
        })
        .catch(() => {});
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [target, isLeaseHolder, myClientId]);

  // Release the lease promptly when closing or navigating away from the browser tab.
  useEffect(() => {
    if (target?.kind !== 'managed') return;
    const projectId = target.id;
    const releaseIfHolder = () => {
      if (isLeaseHolderRef.current) {
        api.releaseLeaseKeepalive(projectId);
      }
    };
    window.addEventListener('pagehide', releaseIfHolder);
    window.addEventListener('beforeunload', releaseIfHolder);
    return () => {
      window.removeEventListener('pagehide', releaseIfHolder);
      window.removeEventListener('beforeunload', releaseIfHolder);
    };
  }, [target]);

  // Live reload: the backend announces file, kind, lease, and remote run changes over SSE for this project only.
  useEffect(() => {
    if (!target) return;
    const projectTarget = target;
    const source = new EventSource(api.projectEventsUrl(projectTarget));
    source.addEventListener('lease', (ev) => {
      try {
        const payload = JSON.parse((ev as MessageEvent).data) as LeaseSseEvent;
        const nextLease = ('lease' in payload ? payload.lease : undefined) ?? payload.snapshot;
        if (nextLease && sameTarget(targetRef.current, projectTarget)) {
          const wasHolder = isLeaseHolderRef.current;
          const nowHolder = nextLease.holder?.clientId === myClientId;
          isLeaseHolderRef.current = nowHolder;
          isLeaseReadOnlyRef.current = !nowHolder;
          setLease(nextLease);
          if (wasHolder && !nowHolder) {
            cancelSave();
          } else if (!wasHolder && nowHolder) {
            void refreshKinds(projectTarget);
            void refreshInterfaces(projectTarget);
            if (projectTarget.kind === 'managed') {
              api.listSecrets(projectTarget.id).then((s) => setSecretKeys(s.keys)).catch(() => {});
            }
            const graphTarget = activeRef.current;
            if (graphTarget) {
              void loadGraph(projectTarget, graphTarget, false).catch(() => {});
            }
          }
        }
      } catch {
        // Ignore malformed SSE lease payload.
      }
    });
    source.addEventListener('run', (ev) => {
      try {
        const payload = JSON.parse((ev as MessageEvent).data) as Partial<ProjectRunSseEvent>;
        if (!sameTarget(targetRef.current, projectTarget)) return;
        if (payload.type === 'project.mode' && (payload.mode === 'edit' || payload.mode === 'run')) {
          setModeState(payload.mode);
          remoteRunRef.current?.({ type: 'project.mode', mode: payload.mode });
        } else if (
          (payload.type === 'run.started' || payload.type === 'run.finished') &&
          'run' in payload &&
          payload.run
        ) {
          remoteRunRef.current?.({ type: payload.type, run: payload.run });
        } else if (payload.type === 'runs.cleared' && typeof payload.graphPath === 'string') {
          remoteRunRef.current?.({
            type: 'runs.cleared',
            graphPath: payload.graphPath,
            clearedAt: typeof payload.clearedAt === 'number' ? payload.clearedAt : Date.now(),
          });
        }
      } catch {
        // Ignore malformed SSE run payload.
      }
    });
    source.addEventListener('graph', (ev) => {
      try {
        const payload = JSON.parse((ev as MessageEvent).data) as {
          type?: 'graph.updated' | 'graph.deleted';
          path?: string;
          document?: unknown;
          layout?: unknown;
          sourceClientId?: string;
          graphs?: string[];
          interfaces?: GraphInterface[];
        };
        if (!sameTarget(targetRef.current, projectTarget) || !payload.path) return;
        if (Array.isArray(payload.graphs)) setGraphs(payload.graphs);
        if (Array.isArray(payload.interfaces)) setInterfaces(payload.interfaces);

        if (payload.type === 'graph.deleted') {
          setModules((prev) => {
            if (!(payload.path! in prev)) return prev;
            const next = { ...prev };
            delete next[payload.path!];
            return next;
          });
          if (activeRef.current === payload.path) {
            const next = payload.graphs?.[0] ?? null;
            setActive(next);
            if (next) {
              void loadGraph(projectTarget, next, true).catch(() => {});
            } else {
              savedPath.current = null;
              savedText.current = null;
            }
          }
          return;
        }

        if (payload.type === 'graph.updated' && payload.document !== undefined) {
          const incoming = applyLayout(readDocument(payload.document), readLayout(payload.layout ?? null));
          setModules((prev) => ({
            ...prev,
            [payload.path!]: { nodes: incoming.nodes, edges: incoming.edges },
          }));
          if (payload.path !== activeRef.current) return;
          if (payload.sourceClientId && payload.sourceClientId === myClientId) return;
          const incomingText = textOf(incoming);
          if (incomingText === savedText.current) return;
          if (savedPath.current !== payload.path || textOf(docRef.current) !== savedText.current) return;
          savedPath.current = payload.path;
          savedText.current = incomingText;
          replacedRef.current({ remote: true });
          setDoc(incoming, { track: 'reset' });
        }
      } catch {
        // Ignore malformed SSE graph payload; next update or manual reload recovers.
      }
    });
    source.onmessage = (event) => {
      const changed = typeof event.data === 'string' ? event.data : '';
      if (changed === '__kinds__') {
        void refreshKinds(projectTarget);
        return;
      }
      api
        .getProject(projectTarget)
        .then((state) => {
          if (sameTarget(targetRef.current, projectTarget)) setGraphs(state.graphs);
        })
        .catch(() => {});
      void refreshInterfaces(projectTarget);
      const graphTarget = activeRef.current;
      if (!graphTarget || (changed && changed !== graphTarget)) return;
      loadGraph(projectTarget, graphTarget, false).catch(() => {
        // A file that cannot be read now is picked up on the next change.
      });
    };
    return () => source.close();
  }, [target, loadGraph, refreshInterfaces, refreshKinds, setDoc, myClientId]);

  // Remember the active graph per project so reopening that project lands on the same tab.
  useEffect(() => {
    const storageKey = projectTargetKey(target);
    if (storageKey && active) writeStoredActiveGraph(storageKey, active);
  }, [target, active]);

  return {
    target,
    meta,
    path,
    usecase,
    readOnly,
    lease,
    isLeaseHolder,
    isLeaseReadOnly,
    graphs,
    active,
    interfaces,
    modules,
    kinds,
    customComponents,
    secretKeys,
    mode,
    error,
    openManaged,
    open,
    close,
    selectGraph,
    createGraph,
    deleteGraph,
    saveNow,
    setMode,
    refreshSecrets,
    setSecret,
    removeSecret,
    renameProject,
    clearError,
  };
}
