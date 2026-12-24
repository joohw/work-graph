import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type SetStateAction } from 'react';
import { dirtyBetween, type GraphTree } from '../../engine/dirty';
import { activeBranchForTrigger } from '../../engine/graph';
import { kindOf, type KindSpec } from '../../engine/registry';
import { keyOf, type GraphRecord, type RunTrigger } from '../../engine/types';
import {
  clearProjectResults,
  getRun,
  getRunDetail,
  getRunResult,
  isRunEnded,
  listRunsState,
  resumeRun,
  startRun,
  stepLayer,
  stepNode,
  stopRun,
  type PersistentRun,
  type RunDetail,
  type RunProgress,
} from '../calc/api';
import { CALC_DELAY, testEntries, type CalcValue, type RunResult } from '../calc/calc';
import { followRun, type RunFollow } from '../calc/follow';
import { arrange } from '../graph/arrange';
import { localKeys, localRecord, nodePaths, writeAt } from '../graph/cluster';
import type { EditOptions } from '../graph/history';
import {
  allNodesSettled,
  clearLastRun,
  filterDirtyResult,
  lastRunKey,
  loadLastRun,
  saveLastRun,
  toGraphRecord,
  type StoredRun,
} from '../graph/lastRun';
import { applyLayout, readLayout, serializeLayout } from '../graph/layoutFile';
import { readDocument, type GraphDocument } from '../graph/store';
import { GRAPH_REF } from '../graphRef';
import type { Locale, translate } from '../i18n';
import type { ProjectMode, ProjectTarget } from '../project/api';
import { MAIN_GRAPH, type ProjectRunSseEvent } from '../project/useProject';
import { withoutRunRoute, withRunRoute, type AppRoute } from '../route';
import { NO_IDS, runMatchesGraph, type ActiveRunState, type RunMode, type StepUnit } from './editorUtils';

interface UseRunControllerOptions {
  root: GraphDocument;
  rootRef: MutableRefObject<GraphDocument>;
  doc: GraphDocument;
  at: string[];
  commitRoot: (next: GraphDocument, options?: EditOptions) => void;
  setScope: (next: string[]) => void;
  currentRecord: GraphRecord;
  currentModules: Record<string, GraphRecord>;
  currentTree: GraphTree;
  projectTarget: ProjectTarget | null;
  projectPath: string | null;
  projectActive: string | null;
  projectModules: Record<string, GraphRecord>;
  readOnly: boolean;
  isLeaseReadOnly: boolean;
  isLeaseReadOnlyRef: MutableRefObject<boolean>;
  saveNow: (docOverride?: GraphDocument) => Promise<void>;
  setProjectMode: (mode: ProjectMode, graphOverride?: GraphRecord) => Promise<{ mode: ProjectMode; run?: PersistentRun }>;
  selectGraph: (path: string) => Promise<void>;
  storageProjectKey: string | null;
  runStorageKey: string;
  kinds: KindSpec[];
  hasProject: boolean;
  managedId: string | null;
  route: AppRoute;
  routeRef: MutableRefObject<AppRoute>;
  routeRunId: string | undefined;
  navigate: (next: AppRoute) => void;
  locale: Locale;
  t: typeof translate;
  setAlertText: (text: string | null) => void;
}

export function useRunController({
  root,
  rootRef,
  doc,
  at,
  commitRoot,
  setScope,
  currentRecord,
  currentModules,
  currentTree,
  projectTarget,
  projectPath,
  projectActive,
  projectModules,
  readOnly,
  isLeaseReadOnly,
  isLeaseReadOnlyRef,
  saveNow,
  setProjectMode,
  selectGraph,
  storageProjectKey,
  runStorageKey,
  kinds,
  hasProject,
  managedId,
  route,
  routeRef,
  routeRunId,
  navigate,
  locale,
  t,
  setAlertText,
}: UseRunControllerOptions) {
  const [topologyUnlocked, setTopologyUnlocked] = useState(true);
  const topologyUnlockedRef = useRef(topologyUnlocked);
  topologyUnlockedRef.current = topologyUnlocked;
  const sessionRunIdRef = useRef<string | null>(null);
  const stepPassKindRef = useRef<StepUnit | null>(null);
  const [projectRuns, setProjectRuns] = useState<PersistentRun[]>([]);
  const [inspectedRun, setInspectedRun] = useState<{
    run: RunDetail;
    doc: GraphDocument;
    result: RunResult;
    error?: string;
  } | null>(null);
  const inspectedRunRef = useRef(inspectedRun);
  inspectedRunRef.current = inspectedRun;
  const [confirmReset, setConfirmReset] = useState(false);
  const restoredKeyRef = useRef<string | null>(null);
  const userStoppedRef = useRef(false);
  const [scopedBase, setScopedBase] = useState<{ key: string; stored: StoredRun | null } | null>(null);
  const [liveRun, setLiveRun] = useState<{
    values: Record<string, CalcValue>;
    errors: Record<string, string>;
    failed: ReadonlySet<string>;
    durations: Record<string, number>;
  } | null>(null);
  const liveRunMetaRef = useRef<{
    id?: string;
    key: string;
    mode: RunMode;
    graph: GraphRecord;
    modules: Record<string, GraphRecord>;
    result?: RunResult;
  } | null>(null);
  const [pending, setPending] = useState<ReadonlySet<string>>(NO_IDS);
  const [activeRun, setActiveRun] = useState<ActiveRunState | null>(null);
  const activeRunRef = useRef<ActiveRunState | null>(null);
  const followRef = useRef<RunFollow | null>(null);
  const [controlBusy, setControlBusy] = useState(false);
  const [counting, setCounting] = useState<ReadonlySet<string>>(NO_IDS);
  const [executing, setExecuting] = useState<ReadonlySet<string>>(NO_IDS);
  const [stepEnded, setStepEnded] = useState(false);
  const timers = useRef<number[]>([]);
  const runSeq = useRef(0);

  const projectIdRef = useRef<string | null>(managedId);
  projectIdRef.current = managedId;
  const projectModulesRef = useRef(currentModules);
  projectModulesRef.current = currentModules;
  const runStorageKeyRef = useRef(runStorageKey);
  runStorageKeyRef.current = runStorageKey;

  const effectiveReadOnly = readOnly || isLeaseReadOnly || inspectedRun !== null;
  const effectiveReadOnlyRef = useRef(effectiveReadOnly);
  effectiveReadOnlyRef.current = effectiveReadOnly;
  const topologyReadOnly = effectiveReadOnly || !topologyUnlocked;
  const isRunMode = !effectiveReadOnly && !topologyUnlocked;
  const displayRoot = inspectedRun ? inspectedRun.doc : root;

  const clearTimers = useCallback(() => {
    for (const timer of timers.current) window.clearTimeout(timer);
    timers.current = [];
  }, []);
  useEffect(() => clearTimers, [clearTimers]);

  const detachActiveRun = useCallback(() => {
    runSeq.current += 1;
    clearTimers();
    followRef.current?.close();
    followRef.current = null;
    userStoppedRef.current = false;
    activeRunRef.current = null;
    liveRunMetaRef.current = null;
    setActiveRun(null);
    setLiveRun(null);
    setControlBusy(false);
    setStepEnded(false);
    setPending(NO_IDS);
    setCounting(NO_IDS);
    setExecuting(NO_IDS);
  }, [clearTimers]);

  const stopActiveRun = useCallback(() => {
    const active = activeRunRef.current;
    detachActiveRun();
    if (active && !isLeaseReadOnlyRef.current) {
      userStoppedRef.current = true;
      void stopRun(active.id, projectIdRef.current).catch(() => {});
    }
  }, [detachActiveRun, isLeaseReadOnlyRef]);

  const handleDocumentReplaced = useCallback(
    (opts?: { remote?: boolean }) => {
      setInspectedRun(null);
      if (opts?.remote) {
        if (!activeRunRef.current) detachActiveRun();
        return;
      }
      if (isLeaseReadOnlyRef.current) detachActiveRun();
      else stopActiveRun();
    },
    [detachActiveRun, stopActiveRun, isLeaseReadOnlyRef],
  );

  const activeBase = useMemo<StoredRun | null>(
    () => (scopedBase?.key === runStorageKey ? scopedBase.stored : loadLastRun(runStorageKey)),
    [scopedBase, runStorageKey],
  );
  const activeBaseRef = useRef(activeBase);
  activeBaseRef.current = activeBase;

  const idleView = useMemo(
    () => (activeBase ? filterDirtyResult(activeBase, currentTree, kinds) : null),
    [activeBase, currentTree, kinds],
  );

  useEffect(() => {
    const live = liveRunMetaRef.current;
    if (!live || (live.id && sessionRunIdRef.current === live.id)) return;
    const editDirty = dirtyBetween({ graph: live.graph, modules: live.modules }, currentTree, kinds, live.mode);
    if (editDirty.nodes.size === 0 && editDirty.ports.size === 0) return;
    const partial: StoredRun | null =
      live.id && live.result
        ? {
            runId: live.id,
            mode: live.mode,
            graph: live.graph,
            modules: live.modules,
            at: Date.now(),
            result: live.result,
          }
        : null;
    const targetKey = live.key;
    stopActiveRun();
    if (partial) {
      saveLastRun(targetKey, partial);
      setScopedBase({ key: targetKey, stored: partial });
    }
  }, [currentTree, kinds, stopActiveRun]);

  useEffect(() => {
    sessionRunIdRef.current = null;
    stepPassKindRef.current = null;
    setTopologyUnlocked(true);
  }, [storageProjectKey]);

  useEffect(() => {
    if (!effectiveReadOnly) return;
    setTopologyUnlocked(false);
  }, [effectiveReadOnly]);

  useEffect(() => {
    if (!isLeaseReadOnly) return;
    setConfirmReset(false);
    if (inspectedRunRef.current !== null) {
      setScope([]);
      setInspectedRun(null);
    }
    const current = routeRef.current;
    if (current.kind !== 'home' && current.runId) {
      navigate(withoutRunRoute(current));
    }
  }, [isLeaseReadOnly, navigate, routeRef, setScope]);

  const prevActiveGraphRef = useRef<string | null>(null);
  useEffect(() => {
    const prev = prevActiveGraphRef.current;
    prevActiveGraphRef.current = projectActive;
    setScope([]);
    setConfirmReset(false);
    if (prev !== null && prev !== projectActive) {
      setInspectedRun(null);
      const current = routeRef.current;
      if (current.kind !== 'home' && current.runId) {
        navigate(withoutRunRoute(current));
      }
    }
  }, [projectActive, navigate, routeRef, setScope]);

  const refreshProjectRuns = useCallback(async () => {
    if (!projectTarget) {
      setProjectRuns([]);
      return;
    }
    try {
      const { runs } = await listRunsState(projectTarget);
      setProjectRuns(runs);
    } catch {
      // Ignore transient network errors when listing runs.
    }
  }, [projectTarget]);

  const followBackendRun = useCallback(
    async (
      runId: string,
      mode: RunMode,
      startGraph: GraphRecord,
      startModules: Record<string, GraphRecord>,
      storageKey: string,
      seq: number,
      runProjectId: string | null,
      all: ReturnType<typeof nodePaths>,
      executable: ReturnType<typeof nodePaths>,
      initialStatus: PersistentRun['status'],
      first?: StepUnit,
    ) => {
      let shownText = '';
      let hadBusy = false;
      const isSession = initialStatus !== 'paused' && first === undefined && !isRunEnded(initialStatus);
      const show = (progress: RunProgress) => {
        const text = JSON.stringify(progress);
        if (text === shownText) return;
        shownText = text;
        const settled = new Set(Object.keys(progress.result.timing));
        const running = new Set(progress.running);
        const isBusy = progress.busy === true;
        if (isBusy) hadBusy = true;
        if (liveRunMetaRef.current && seq === runSeq.current) {
          liveRunMetaRef.current.result = progress.result;
        }
        setLiveRun({
          values: progress.result.values,
          errors: progress.result.errors,
          failed: new Set(progress.result.failed),
          durations: progress.result.durations ?? {},
        });
        setExecuting(running);
        setCounting(
          new Set(
            all
              .filter((p) => running.has(p.key) && (p.node.type === CALC_DELAY || p.node.type === GRAPH_REF))
              .map((p) => p.key),
          ),
        );
        if (progress.run.status === 'paused') {
          setPending(new Set(executable.filter((p) => !settled.has(p.key)).map((p) => p.key)));
          return;
        }
        if (isSession && !isBusy) {
          setPending(NO_IDS);
          if (hadBusy) {
            hadBusy = false;
            activeRunRef.current = null;
            setActiveRun(null);
            setControlBusy(false);
            const hasResult =
              Object.keys(progress.result.timing).length > 0 || Object.keys(progress.result.errors).length > 0;
            if (hasResult) {
              const latestGraph = toGraphRecord(rootRef.current);
              const stored: StoredRun = {
                runId: progress.run.id,
                mode,
                graph: latestGraph,
                modules: projectModulesRef.current,
                at: Date.now(),
                result: progress.result,
              };
              saveLastRun(storageKey, stored);
              setScopedBase({ key: storageKey, stored });
            }
            stepPassKindRef.current = null;
            const passFailed =
              (progress.result.failed?.length ?? 0) > 0 || Object.keys(progress.result.errors).length > 0;
            setStepEnded(!passFailed);
            void refreshProjectRuns();
          }
          return;
        }
        setPending(new Set(executable.filter((p) => !settled.has(p.key)).map((p) => p.key)));
      };

      const track = (status: ActiveRunState['status'], isPassBusy?: boolean) => {
        const current = activeRunRef.current;
        if (isSession && status === 'running' && isPassBusy === false) {
          if (current !== null) {
            activeRunRef.current = null;
            setActiveRun(null);
          }
          return;
        }
        if (current?.id !== runId) {
          if (isSession && (status === 'paused' || isPassBusy)) {
            activeRunRef.current = { id: runId, status };
            setActiveRun(activeRunRef.current);
          }
          return;
        }
        if (current.status === status) return;
        activeRunRef.current = { id: runId, status };
        setActiveRun(activeRunRef.current);
      };

      if (!isRunEnded(initialStatus) && !isSession) {
        activeRunRef.current = { id: runId, status: initialStatus === 'paused' ? 'paused' : 'running' };
        setActiveRun(activeRunRef.current);
      }

      if (first && !isRunEnded(initialStatus)) {
        try {
          const stepped = await (first === 'layer' ? stepLayer(runId, runProjectId) : stepNode(runId, runProjectId));
          if (seq !== runSeq.current) {
            void stopRun(runId, runProjectId).catch(() => {});
            return;
          }
          track(stepped.status === 'paused' ? 'paused' : 'running', true);
        } catch (err) {
          const latest = await getRun(runId, runProjectId).catch(() => null);
          if (!latest || !isRunEnded(latest.status)) throw err;
        }
      }

      const follow = followRun(
        runId,
        (next) => {
          if (seq !== runSeq.current) return;
          show(next);
          track(next.run.status === 'paused' ? 'paused' : 'running', next.busy);
        },
        runProjectId,
      );
      followRef.current = follow;
      const settled = await follow.done;
      if (followRef.current === follow) followRef.current = null;
      if (!settled || seq !== runSeq.current) {
        if (seq !== runSeq.current && first !== undefined && !sessionRunIdRef.current) {
          void stopRun(runId, runProjectId).catch(() => {});
        }
        return;
      }

      if (sessionRunIdRef.current === runId) sessionRunIdRef.current = null;
      stepPassKindRef.current = null;
      const stoppedByUser = userStoppedRef.current;
      userStoppedRef.current = false;
      activeRunRef.current = null;
      setActiveRun(null);
      setControlBusy(false);

      if (settled.error && !(stoppedByUser && settled.run.status === 'stopped')) {
        throw new Error(settled.error);
      }

      const hasSettledResult =
        Object.keys(settled.result.timing).length > 0 || Object.keys(settled.result.errors).length > 0;
      if (hasSettledResult) {
        const stored: StoredRun = {
          runId: settled.run.id,
          mode,
          graph: toGraphRecord(rootRef.current),
          modules: projectModulesRef.current,
          at: Date.now(),
          result: settled.result,
        };
        saveLastRun(storageKey, stored);
        setScopedBase({ key: storageKey, stored });
      }
      liveRunMetaRef.current = null;
      setLiveRun(null);
      setPending(NO_IDS);
      setExecuting(NO_IDS);
      setCounting(NO_IDS);
      const settledFailed =
        (settled.result.failed?.length ?? 0) > 0 || Object.keys(settled.result.errors).length > 0;
      if (settled.run.status === 'succeeded' && !settledFailed) {
        setStepEnded(true);
      } else if (settledFailed) {
        setStepEnded(false);
      }
      void refreshProjectRuns();
      if (
        (!stoppedByUser || settled.run.status !== 'stopped') &&
        settled.run.status !== 'succeeded' &&
        !settledFailed
      ) {
        setAlertText(t('app.calcFailed', { message: `run ${settled.run.status}` }));
      }
    },
    [rootRef, refreshProjectRuns, setAlertText, t],
  );

  const run = useCallback(
    async (
      mode: RunMode,
      first?: StepUnit,
      trigger?: RunTrigger,
      rootOverride?: GraphDocument,
      retryFailed = false,
    ) => {
      clearTimers();
      setInspectedRun(null);
      const current = routeRef.current;
      if (current.kind !== 'home' && current.runId) {
        navigate(withoutRunRoute(current));
      }
      userStoppedRef.current = false;
      setControlBusy(false);
      setStepEnded(false);
      setCounting(NO_IDS);
      setExecuting(NO_IDS);

      const effectiveRoot = rootOverride ?? root;
      const startGraph = structuredClone(rootOverride ? toGraphRecord(rootOverride) : currentRecord);
      const startModules =
        projectTarget && projectActive && rootOverride
          ? structuredClone({ ...projectModules, [projectActive]: startGraph })
          : structuredClone(currentModules);
      const startTree: GraphTree = { graph: startGraph, modules: startModules };
      const storageKey = runStorageKeyRef.current;
      const candidateBase = activeBaseRef.current;
      const useIncremental =
        candidateBase !== null &&
        candidateBase.mode === mode &&
        Boolean(candidateBase.runId) &&
        (retryFailed || first === undefined || !allNodesSettled(candidateBase, startTree, kinds));
      const baseForRun = useIncremental ? candidateBase : null;
      const forceDirty = new Set<string>();
      if (trigger) forceDirty.add(trigger.nodeId);
      if (retryFailed && baseForRun) {
        for (const key of baseForRun.result.failed ?? []) forceDirty.add(key.split('/')[0]);
        for (const key of Object.keys(baseForRun.result.errors)) forceDirty.add(key.split('/')[0]);
      }
      const prefiltered = baseForRun
        ? filterDirtyResult(baseForRun, startTree, kinds, forceDirty.size > 0 ? forceDirty : undefined)
        : null;

      const all = nodePaths(effectiveRoot);
      const activeTopSet =
        mode === 'play' && trigger ? activeBranchForTrigger(startGraph, trigger.nodeId, kinds) : null;
      const executable = all.filter((p) => {
        const kind = kindOf(kinds, p.node.type);
        if (kind?.role === 'testInput') return mode === 'test' && !p.key.includes('/');
        if (activeTopSet) {
          const topId = p.key.split('/')[0];
          return activeTopSet.has(topId);
        }
        return true;
      });
      setLiveRun({
        values: prefiltered ? prefiltered.values : {},
        errors: prefiltered ? prefiltered.errors : {},
        failed: prefiltered ? prefiltered.failed : NO_IDS,
        durations: prefiltered ? prefiltered.durations : {},
      });
      setPending(
        new Set(executable.filter((p) => !(prefiltered && prefiltered.settled.has(p.key))).map((p) => p.key)),
      );

      const runProjectId = projectIdRef.current;
      const activeSessionId = mode === 'play' ? sessionRunIdRef.current : null;
      if (activeSessionId && followRef.current) {
        stepPassKindRef.current = first ?? null;
        try {
          const started = await startRun(
            effectiveRoot,
            mode,
            first !== undefined,
            undefined,
            projectTarget,
            projectActive,
            trigger,
            { sessionId: activeSessionId, retryFailed },
          );
          activeRunRef.current = { id: started.id, status: first ? 'paused' : 'running' };
          setActiveRun(activeRunRef.current);
          if (first) {
            const stepped = await (first === 'layer'
              ? stepLayer(started.id, runProjectId)
              : stepNode(started.id, runProjectId));
            activeRunRef.current = { id: started.id, status: stepped.status === 'paused' ? 'paused' : 'running' };
            setActiveRun(activeRunRef.current);
          }
        } catch (err) {
          setPending(NO_IDS);
          setAlertText(t('app.calcFailed', { message: err instanceof Error ? err.message : String(err) }));
        }
        return;
      }

      const seq = ++runSeq.current;
      followRef.current?.close();
      followRef.current = null;
      const previous = activeRunRef.current;
      activeRunRef.current = null;
      setActiveRun(null);

      liveRunMetaRef.current = {
        key: storageKey,
        mode,
        graph: startGraph,
        modules: startModules,
      };

      if (previous) await stopRun(previous.id, projectIdRef.current).catch(() => {});
      if (seq !== runSeq.current) return;

      try {
        const started = await startRun(
          effectiveRoot,
          mode,
          first !== undefined,
          baseForRun?.runId,
          projectTarget,
          projectActive,
          trigger,
          retryFailed ? { retryFailed: true } : undefined,
        );
        if (seq !== runSeq.current) {
          void stopRun(started.id, runProjectId).catch(() => {});
          return;
        }
        if (liveRunMetaRef.current) liveRunMetaRef.current.id = started.id;
        void refreshProjectRuns();
        await followBackendRun(
          started.id,
          mode,
          startGraph,
          startModules,
          storageKey,
          seq,
          runProjectId,
          all,
          executable,
          started.status,
          first,
        );
      } catch (err) {
        if (seq !== runSeq.current) return;
        stopActiveRun();
        setAlertText(t('app.calcFailed', { message: err instanceof Error ? err.message : String(err) }));
      }
    },
    [
      clearTimers,
      routeRef,
      root,
      currentRecord,
      projectTarget,
      projectActive,
      projectModules,
      currentModules,
      kinds,
      followBackendRun,
      stopActiveRun,
      refreshProjectRuns,
      navigate,
      setAlertText,
      t,
    ],
  );

  const inspectHistoricalRun = useCallback(
    async (summary: PersistentRun) => {
      if (readOnly || isLeaseReadOnlyRef.current || topologyUnlockedRef.current) return;
      const runProjectId = projectIdRef.current;
      if (!isRunEnded(summary.status)) {
        setInspectedRun(null);
        const current = routeRef.current;
        if (current.kind !== 'home' && current.runId) navigate(withoutRunRoute(current));
        const startGraph = structuredClone(currentRecord);
        const startModules = structuredClone(currentModules);
        const all = nodePaths(root);
        const executable = all.filter((p) => {
          const kind = kindOf(kinds, p.node.type);
          if (kind?.role === 'testInput') return summary.mode === 'test' && !p.key.includes('/');
          return true;
        });
        const seq = ++runSeq.current;
        followRef.current?.close();
        followRef.current = null;
        liveRunMetaRef.current = {
          id: summary.id,
          key: runStorageKeyRef.current,
          mode: summary.mode,
          graph: startGraph,
          modules: startModules,
        };
        setPending(new Set(executable.map((p) => p.key)));
        try {
          await followBackendRun(
            summary.id,
            summary.mode,
            startGraph,
            startModules,
            runStorageKeyRef.current,
            seq,
            runProjectId,
            all,
            executable,
            summary.status,
          );
        } catch (err) {
          if (seq === runSeq.current) {
            stopActiveRun();
            setAlertText(t('app.calcFailed', { message: err instanceof Error ? err.message : String(err) }));
          }
        }
        return;
      }

      try {
        const [detail, progress] = await Promise.all([
          getRunDetail(summary.id, runProjectId),
          getRunResult(summary.id, runProjectId),
        ]);
        const layout = readLayout(serializeLayout(rootRef.current));
        const snapshotDoc = applyLayout(
          readDocument({ format: 'work-graph', version: 1, nodes: detail.graph.nodes, edges: detail.graph.edges }),
          layout,
        );
        setScope([]);
        setInspectedRun({
          run: detail,
          doc: snapshotDoc,
          result: progress.result,
          ...(progress.error ? { error: progress.error } : {}),
        });
        navigate(withRunRoute(routeRef.current, summary.id));
      } catch (err) {
        setAlertText(t('app.calcFailed', { message: err instanceof Error ? err.message : String(err) }));
      }
    },
    [
      readOnly,
      isLeaseReadOnlyRef,
      routeRef,
      currentRecord,
      currentModules,
      root,
      rootRef,
      kinds,
      followBackendRun,
      stopActiveRun,
      navigate,
      setScope,
      setAlertText,
      t,
    ],
  );

  const exitInspectedRun = useCallback(() => {
    setScope([]);
    setInspectedRun(null);
    if (route.kind !== 'home' && route.runId) {
      navigate(withoutRunRoute(route));
    }
  }, [route, navigate, setScope]);

  const canInspectRuns = !readOnly && !isLeaseReadOnly && !topologyUnlocked;

  useEffect(() => {
    if (!hasProject || !projectActive) return;
    if (!routeRunId || !canInspectRuns) {
      if (!canInspectRuns && routeRunId) {
        navigate(withoutRunRoute(routeRef.current));
      }
      if (inspectedRunRef.current !== null) {
        setScope([]);
        setInspectedRun(null);
      }
      return;
    }
    if (inspectedRunRef.current?.run.id === routeRunId) return;
    let cancelled = false;
    const runProjectId = projectIdRef.current;
    void Promise.all([getRunDetail(routeRunId, runProjectId), getRunResult(routeRunId, runProjectId)])
      .then(([detail, progress]) => {
        if (cancelled || readOnly || isLeaseReadOnlyRef.current || topologyUnlockedRef.current) return;
        if (!isRunEnded(detail.status)) {
          navigate(withoutRunRoute(routeRef.current));
          return;
        }
        const layout = readLayout(serializeLayout(rootRef.current));
        const snapshotDoc = applyLayout(
          readDocument({ format: 'work-graph', version: 1, nodes: detail.graph.nodes, edges: detail.graph.edges }),
          layout,
        );
        setScope([]);
        setInspectedRun({
          run: detail,
          doc: snapshotDoc,
          result: progress.result,
          ...(progress.error ? { error: progress.error } : {}),
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setAlertText(t('app.calcFailed', { message: err instanceof Error ? err.message : String(err) }));
        navigate(withoutRunRoute(routeRef.current));
      });
    return () => {
      cancelled = true;
    };
  }, [hasProject, projectActive, routeRunId, canInspectRuns, readOnly, isLeaseReadOnlyRef, navigate, routeRef, rootRef, setScope, setAlertText, t]);

  useEffect(() => {
    if (!projectTarget || !projectActive) {
      setProjectRuns([]);
      restoredKeyRef.current = null;
      return;
    }
    const target = projectTarget;
    const activeGraph = projectActive;
    const storageKey = runStorageKey;
    const runProjectId = target.kind === 'managed' ? target.id : null;
    let cancelled = false;

    const syncRuns = async () => {
      let runs: PersistentRun[];
      let clearedGraphs: Record<string, number>;
      try {
        const res = await listRunsState(target);
        runs = res.runs;
        clearedGraphs = res.clearedGraphs;
      } catch {
        return;
      }
      if (cancelled) return;
      setProjectRuns(runs);

      if (restoredKeyRef.current === storageKey) return;
      restoredKeyRef.current = storageKey;

      if (activeRunRef.current || liveRunMetaRef.current) return;

      const matching = runs.filter((r) => runMatchesGraph(r, activeGraph));
      const live = matching.find((r) => !isRunEnded(r.status));
      if (live) {
        const startGraph = structuredClone(toGraphRecord(rootRef.current));
        const startModules = structuredClone(projectModules);
        const all = nodePaths(rootRef.current);
        const executable = all.filter((p) => {
          const kind = kindOf(kinds, p.node.type);
          if (kind?.role === 'testInput') return live.mode === 'test' && !p.key.includes('/');
          return true;
        });
        const seq = ++runSeq.current;
        liveRunMetaRef.current = {
          id: live.id,
          key: storageKey,
          mode: live.mode,
          graph: startGraph,
          modules: startModules,
        };
        setPending(new Set(executable.map((p) => p.key)));
        try {
          await followBackendRun(
            live.id,
            live.mode,
            startGraph,
            startModules,
            storageKey,
            seq,
            runProjectId,
            all,
            executable,
            live.status,
          );
        } catch {
          if (!cancelled && seq === runSeq.current) stopActiveRun();
        }
        return;
      }

      if (clearedGraphs[activeGraph] !== undefined) {
        clearLastRun(storageKey);
        setScopedBase({ key: storageKey, stored: null });
        return;
      }

      const latestEnded = matching.find((r) => isRunEnded(r.status));
      if (!latestEnded || activeBaseRef.current?.runId === latestEnded.id) return;
      try {
        const [detail, progress] = await Promise.all([
          getRunDetail(latestEnded.id, runProjectId),
          getRunResult(latestEnded.id, runProjectId),
        ]);
        if (cancelled || runStorageKeyRef.current !== storageKey) return;
        const hasSettled =
          Object.keys(progress.result.timing).length > 0 || Object.keys(progress.result.errors).length > 0;
        if (!hasSettled) return;
        const stored: StoredRun = {
          runId: detail.id,
          mode: detail.mode,
          graph: detail.graph,
          modules: detail.modules ?? {},
          at: detail.endedAt ?? detail.createdAt ?? Date.now(),
          result: progress.result,
        };
        saveLastRun(storageKey, stored);
        setScopedBase({ key: storageKey, stored });
      } catch {
        // Ignore if run detail could not be restored.
      }
    };

    void syncRuns();
    return () => {
      cancelled = true;
    };
  }, [projectTarget, projectActive, projectModules, runStorageKey, kinds, rootRef, followBackendRun, stopActiveRun]);

  const handleRemoteRunEvent = useCallback(
    (event: ProjectRunSseEvent) => {
      if (event.type === 'runs.cleared') {
        const targetGraph = event.graphPath || MAIN_GRAPH;
        const clearedKey = lastRunKey(storageProjectKey, targetGraph);
        clearLastRun(clearedKey);
        if (targetGraph === (projectActive ?? MAIN_GRAPH)) {
          if (!activeRunRef.current) detachActiveRun();
          setScopedBase({ key: clearedKey, stored: null });
        }
        return;
      }
      if (event.type === 'project.mode') {
        if (!effectiveReadOnlyRef.current) setTopologyUnlocked(event.mode === 'edit');
        if (event.mode === 'edit' && sessionRunIdRef.current) sessionRunIdRef.current = null;
        return;
      }
      if (event.type === 'run.finished') {
        setProjectRuns((prev) => prev.map((r) => (r.id === event.run.id ? event.run : r)));
        void refreshProjectRuns();
        return;
      }
      const remoteRun = event.run;
      void refreshProjectRuns();
      if (
        sessionRunIdRef.current === remoteRun.id ||
        liveRunMetaRef.current?.id === remoteRun.id ||
        activeRunRef.current?.id === remoteRun.id
      ) {
        return;
      }
      if (!runMatchesGraph(remoteRun, projectActive)) return;
      setInspectedRun(null);
      const prev = activeBaseRef.current;
      const startGraph = structuredClone(currentRecord);
      const startModules = structuredClone(currentModules);
      const all = nodePaths(rootRef.current);
      const executable = all.filter((p) => {
        const kind = kindOf(kinds, p.node.type);
        if (kind?.role === 'testInput') return remoteRun.mode === 'test' && !p.key.includes('/');
        return true;
      });
      const seq = ++runSeq.current;
      followRef.current?.close();
      followRef.current = null;
      setLiveRun({
        values: prev?.result.values ?? {},
        errors: prev?.result.errors ?? {},
        failed: prev ? new Set(prev.result.failed) : NO_IDS,
        durations: prev?.result.durations ?? {},
      });
      liveRunMetaRef.current = {
        id: remoteRun.id,
        key: runStorageKeyRef.current,
        mode: remoteRun.mode,
        graph: startGraph,
        modules: startModules,
      };
      setPending(new Set(executable.map((p) => p.key)));
      void followBackendRun(
        remoteRun.id,
        remoteRun.mode,
        startGraph,
        startModules,
        runStorageKeyRef.current,
        seq,
        projectIdRef.current,
        all,
        executable,
        remoteRun.status,
      ).catch(() => {
        if (seq === runSeq.current) detachActiveRun();
      });
    },
    [
      projectActive,
      storageProjectKey,
      currentRecord,
      currentModules,
      rootRef,
      kinds,
      followBackendRun,
      detachActiveRun,
      refreshProjectRuns,
    ],
  );

  const advance = useCallback(
    async (unit: StepUnit) => {
      if (isLeaseReadOnlyRef.current) return;
      const current = activeRunRef.current;
      if (!current) {
        if (!stepEnded) void run('play', unit);
        return;
      }
      if (current.status !== 'paused' || controlBusy) return;
      setControlBusy(true);
      try {
        const updated =
          unit === 'layer'
            ? await stepLayer(current.id, projectIdRef.current)
            : await stepNode(current.id, projectIdRef.current);
        if (activeRunRef.current?.id !== current.id) return;
        const next: ActiveRunState = { id: current.id, status: updated.status === 'paused' ? 'paused' : 'running' };
        activeRunRef.current = next;
        setActiveRun(next);
      } catch (err) {
        setAlertText(t('app.stepFailed', { message: err instanceof Error ? err.message : String(err) }));
      } finally {
        setControlBusy(false);
      }
    },
    [isLeaseReadOnlyRef, run, stepEnded, controlBusy, setAlertText, t],
  );

  const pendingAdvance = useRef<StepUnit | null>(null);
  const advanceMain = useCallback(
    (unit: StepUnit) => {
      if (isLeaseReadOnlyRef.current) return;
      if (projectPath && projectActive !== MAIN_GRAPH) {
        pendingAdvance.current = unit;
        void selectGraph(MAIN_GRAPH);
        return;
      }
      void advance(unit);
    },
    [isLeaseReadOnlyRef, projectPath, projectActive, selectGraph, advance],
  );
  useEffect(() => {
    if (pendingAdvance.current && projectActive === MAIN_GRAPH) {
      const unit = pendingAdvance.current;
      pendingAdvance.current = null;
      void advance(unit);
    }
  }, [projectActive, advance]);

  const entries = useMemo(() => testEntries(displayRoot.nodes), [displayRoot.nodes, locale]);

  const effectiveValues = inspectedRun
    ? inspectedRun.result.values
    : liveRun
      ? liveRun.values
      : (idleView?.values ?? {});
  const effectiveErrors = inspectedRun
    ? inspectedRun.result.errors
    : liveRun
      ? liveRun.errors
      : (idleView?.errors ?? {});
  const inspectedFailed = useMemo(
    () => (inspectedRun ? new Set(inspectedRun.result.failed) : NO_IDS),
    [inspectedRun],
  );
  const effectiveFailed = inspectedRun ? inspectedFailed : liveRun ? liveRun.failed : (idleView?.failed ?? NO_IDS);
  const effectiveDurations = inspectedRun
    ? (inspectedRun.result.durations ?? {})
    : liveRun
      ? liveRun.durations
      : (idleView?.durations ?? {});

  const shown = useMemo(
    () => ({
      values: localRecord(effectiveValues, at),
      errors: localRecord(effectiveErrors, at),
      durations: localRecord(effectiveDurations, at),
    }),
    [effectiveValues, effectiveErrors, effectiveDurations, at],
  );

  const busy = useMemo(
    () => (inspectedRun ? NO_IDS : new Set(localKeys([...counting, ...executing], at))),
    [inspectedRun, counting, executing, at],
  );

  const ran = useMemo(() => {
    if (inspectedRun) {
      const ids = new Set<string>();
      for (const key of Object.keys(inspectedRun.result.timing ?? {})) {
        const localId = localKeys([key], at)[0];
        if (localId && !inspectedFailed.has(key)) ids.add(localId);
      }
      return ids;
    }
    if (!liveRun) return new Set(localKeys(idleView?.settled ?? NO_IDS, at));
    const ids = new Set<string>();
    for (const key of Object.keys(shown.values)) {
      const localId = key.split(':')[0];
      const fullKey = keyOf(at, localId);
      if (!pending.has(fullKey) && !effectiveFailed.has(fullKey)) ids.add(localId);
    }
    return ids;
  }, [inspectedRun, inspectedFailed, liveRun, idleView, shown.values, at, pending, effectiveFailed]);

  const failedShown = useMemo(() => new Set(localKeys(effectiveFailed, at)), [effectiveFailed, at]);
  const hasFailed = effectiveFailed.size > 0 || Object.keys(effectiveErrors).length > 0;
  const canRun = !isLeaseReadOnly && pending.size === 0;

  const runTest = useCallback(() => {
    if (!isLeaseReadOnlyRef.current) void run('test');
  }, [isLeaseReadOnlyRef, run]);

  const triggerNode = useCallback(
    (nodeId: string, patch?: Record<string, unknown>) => {
      if (isLeaseReadOnlyRef.current || effectiveReadOnly || topologyUnlocked) return;
      const nextDoc = patch
        ? {
            ...doc,
            nodes: doc.nodes.map((n) => (n.id === nodeId ? { ...n, data: { ...n.data, ...patch } } : n)),
          }
        : doc;
      const nextRoot = writeAt(root, at, nextDoc);
      void saveNow(nextRoot).catch(() => {});
      void run('play', undefined, at.length === 0 ? { nodeId } : undefined, nextRoot);
    },
    [isLeaseReadOnlyRef, effectiveReadOnly, topologyUnlocked, doc, root, at, saveNow, run],
  );

  const clearRunResults = useCallback(
    (persistBackend = true) => {
      const storageKey = runStorageKeyRef.current;
      clearLastRun(storageKey);
      setScopedBase({ key: storageKey, stored: null });
      if (persistBackend && projectTarget && !readOnly && !isLeaseReadOnly) {
        void clearProjectResults(projectTarget, projectActive).catch(() => {});
      }
    },
    [projectTarget, projectActive, readOnly, isLeaseReadOnly],
  );

  const enterEditMode = useCallback(() => {
    if (effectiveReadOnly) return;
    if (activeRunRef.current && !sessionRunIdRef.current) stopActiveRun();
    else detachActiveRun();
    const seq = runSeq.current;
    sessionRunIdRef.current = null;
    stepPassKindRef.current = null;
    setStepEnded(false);
    setTopologyUnlocked(true);
    clearRunResults(false);
    void setProjectMode('edit')
      .catch(() => {})
      .finally(() => {
        if (seq === runSeq.current) clearRunResults(true);
        void refreshProjectRuns();
      });
  }, [effectiveReadOnly, stopActiveRun, detachActiveRun, clearRunResults, setProjectMode, refreshProjectRuns]);

  const saveAndEnterRunMode = useCallback(async () => {
    if (effectiveReadOnly) return;
    if (activeRunRef.current && !sessionRunIdRef.current) stopActiveRun();
    let nextRoot = root;
    if (doc.nodes.length >= 2) {
      const arranged = arrange(doc.nodes, doc.edges);
      const positions = new Map(arranged.map((n) => [n.id, n.position] as const));
      const nextDoc = {
        ...doc,
        nodes: doc.nodes.map((n) => (positions.has(n.id) ? { ...n, position: positions.get(n.id)! } : n)),
      };
      nextRoot = writeAt(root, at, nextDoc);
      commitRoot(nextRoot);
    }
    setStepEnded(false);
    setTopologyUnlocked(false);
    const startGraph = structuredClone(toGraphRecord(nextRoot));
    const startModules = structuredClone(
      projectTarget && projectActive ? { ...projectModules, [projectActive]: startGraph } : projectModules,
    );
    try {
      await saveNow(nextRoot);
      const res = await setProjectMode('run', startGraph);
      if (res.run && sessionRunIdRef.current !== res.run.id) {
        sessionRunIdRef.current = res.run.id;
        stepPassKindRef.current = null;
        void refreshProjectRuns();
        const all = nodePaths(nextRoot);
        const seq = ++runSeq.current;
        followRef.current?.close();
        followRef.current = null;
        liveRunMetaRef.current = {
          id: res.run.id,
          key: runStorageKeyRef.current,
          mode: 'play',
          graph: startGraph,
          modules: startModules,
        };
        void followBackendRun(
          res.run.id,
          'play',
          startGraph,
          startModules,
          runStorageKeyRef.current,
          seq,
          projectIdRef.current,
          all,
          all,
          res.run.status,
        ).catch(() => {
          if (seq === runSeq.current) detachActiveRun();
        });
      }
    } catch {
      // Backend mode errors show in project status/alerts on next action.
    }
  }, [
    effectiveReadOnly,
    stopActiveRun,
    root,
    doc,
    at,
    commitRoot,
    projectTarget,
    projectActive,
    projectModules,
    saveNow,
    setProjectMode,
    refreshProjectRuns,
    followBackendRun,
    detachActiveRun,
  ]);

  const retryFailed = useCallback(async () => {
    if (isLeaseReadOnlyRef.current) return;
    const current = activeRunRef.current;
    if (current) {
      if (current.status !== 'paused' || controlBusy) return;
      setControlBusy(true);
      try {
        const updated = await resumeRun(current.id, projectIdRef.current);
        if (activeRunRef.current?.id !== current.id) return;
        const next: ActiveRunState = { id: current.id, status: updated.status === 'paused' ? 'paused' : 'running' };
        activeRunRef.current = next;
        setActiveRun(next);
      } catch (err) {
        setAlertText(t('app.pauseResumeFailed', { message: err instanceof Error ? err.message : String(err) }));
      } finally {
        setControlBusy(false);
      }
      return;
    }
    void run('play', undefined, undefined, undefined, hasFailed);
  }, [isLeaseReadOnlyRef, controlBusy, run, hasFailed, setAlertText, t]);

  const handleSetTopologyUnlocked = useCallback(
    (next: SetStateAction<boolean>) => {
      const resolved = typeof next === 'function' ? next(topologyUnlocked) : next;
      if (resolved) enterEditMode();
      else void saveAndEnterRunMode();
    },
    [topologyUnlocked, enterEditMode, saveAndEnterRunMode],
  );

  const performReset = useCallback(() => {
    setConfirmReset(false);
    if (isLeaseReadOnlyRef.current) return;
    stopActiveRun();
    clearRunResults();
  }, [isLeaseReadOnlyRef, stopActiveRun, clearRunResults]);

  return {
    topologyUnlocked,
    effectiveReadOnly,
    topologyReadOnly,
    isRunMode,
    displayRoot,
    projectRuns,
    inspectedRun,
    confirmReset,
    setConfirmReset,
    pending,
    counting,
    activeRun,
    controlBusy,
    stepEnded,
    entries,
    shown,
    busy,
    ran,
    failedShown,
    hasFailed,
    canRun,
    setStepEnded,
    handleDocumentReplaced,
    handleRemoteRunEvent,
    refreshProjectRuns,
    inspectHistoricalRun,
    exitInspectedRun,
    advanceMain,
    runTest,
    triggerNode,
    clearRunResults,
    enterEditMode,
    saveAndEnterRunMode,
    retryFailed,
    handleSetTopologyUnlocked,
    performReset,
  };
}
