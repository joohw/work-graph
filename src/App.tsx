import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type SetStateAction,
} from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';
import { Background, ConnectionLineType, ControlButton, Controls, ReactFlow, ReactFlowProvider } from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { GraphTree } from '../engine/dirty';
import { kindsOf } from '../examples/kinds';
import { CanvasBanners } from './app/CanvasBanners';
import { EditorDialogs } from './app/EditorDialogs';
import { EditorHeader } from './app/EditorHeader';
import { WIRE_SHAPE, fitViewOptionsFor, folderName, hasCode, sameLevel, type MenuState } from './app/editorUtils';
import { useAppRoute } from './app/useAppRoute';
import { useCanvasActions } from './app/useCanvasActions';
import { useRunController } from './app/useRunController';
import { PREVIEW, testBindingEdges } from './calc/calc';
import { CalcContext } from './calc/context';
import { type MenuItem } from './ContextMenu';
import { edgeTypes } from './edgeTypes';
import { EXAMPLES } from './examples';
import { docAt, localKeys, scopeTrail, validScope, writeAt } from './graph/cluster';
import { UndoStack, type EditOptions } from './graph/history';
import { lastRunKey, toGraphRecord } from './graph/lastRun';
import type { HeightResizableNode } from './graph/nodeHeight';
import { EMPTY_DOCUMENT, type GraphDocument } from './graph/store';
import { loadViewport, saveViewport, viewportKey } from './graph/viewport';
import { HoldTracker } from './HoldTracker';
import { HomePage } from './HomePage';
import { LOCALES, useI18n } from './i18n';
import { nodeTypesFor } from './nodeTypes';
import { listGlobalSecrets } from './project/api';
import { ProjectContext } from './project/context';
import { MAIN_GRAPH, projectTargetKey, useProject, type ProjectRunSseEvent } from './project/useProject';

function Editor() {
  const { t, locale, setLocale } = useI18n();
  const [root, setRoot] = useState<GraphDocument>(EMPTY_DOCUMENT);
  const [history] = useState(() => new UndoStack<GraphDocument>());
  const rootRef = useRef(root);
  rootRef.current = root;
  const [scope, setScope] = useState<string[]>([]);
  const [codeNodeId, setCodeNodeId] = useState<string | null>(null);
  const [noteNodeId, setNoteNodeId] = useState<string | null>(null);
  const [previewNodeId, setPreviewNodeId] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [createDialog, setCreateDialog] = useState<{ initialTemplate?: string; initialName?: string } | null>(null);
  const [secretsOpen, setSecretsOpen] = useState(false);
  const [globalSecretsOpen, setGlobalSecretsOpen] = useState(false);
  const [globalSecretKeys, setGlobalSecretKeys] = useState<string[]>([]);
  const [renameDialogOpen, setRenameDialogOpen] = useState(false);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [alertText, setAlertText] = useState<string | null>(null);

  const stepEndedResetRef = useRef<(ended: boolean) => void>(() => {});
  const commitRoot = useCallback(
    (next: GraphDocument, options?: EditOptions) => {
      const current = rootRef.current;
      if (options?.track === 'reset') history.reset();
      if (sameLevel(current, next)) return;
      if (!options?.track) history.record(current, options?.merge);
      rootRef.current = next;
      setRoot(next);
      if (options?.track !== 'reset') stepEndedResetRef.current(false);
    },
    [history],
  );

  const onDocumentReplacedRef = useRef<(opts?: { remote?: boolean }) => void>(() => {});
  const onRemoteRunRef = useRef<(event: ProjectRunSseEvent) => void>(() => {});

  const project = useProject({
    doc: root,
    setDoc: commitRoot,
    onDocumentReplaced: (opts) => onDocumentReplacedRef.current(opts),
    onRemoteRunEvent: (event) => onRemoteRunRef.current(event),
  });

  const { open: openProjectByPath, openManaged: openProjectById, close: closeProjectState } = project;
  const {
    route,
    routeRef,
    routeRunId,
    routeBusy,
    routeError,
    setRouteError,
    projectsList,
    recentProjects,
    navigate,
    openManagedProject,
    handleCreateProject,
    handleDeleteProject,
    goHome,
    openExample,
  } = useAppRoute({
    openProjectById,
    openProjectByPath,
    closeProjectState,
    onRouteChanging: () => {
      setSecretsOpen(false);
      setRenameDialogOpen(false);
    },
  });

  const managedId = project.target?.kind === 'managed' ? project.target.id : null;
  const hasProject = project.target !== null;
  const readOnly = project.readOnly;
  const isLeaseReadOnly = project.isLeaseReadOnly;
  const isLeaseReadOnlyRef = useRef(isLeaseReadOnly);
  isLeaseReadOnlyRef.current = isLeaseReadOnly;

  const storageProjectKey = projectTargetKey(project.target);
  const runStorageKey = useMemo(
    () => lastRunKey(storageProjectKey, project.active ?? MAIN_GRAPH),
    [storageProjectKey, project.active],
  );

  const kinds = useMemo(
    () => (project.kinds.length > 0 ? project.kinds : kindsOf(project.usecase)),
    [project.kinds, project.usecase],
  );
  const flowNodeTypes = useMemo(
    () => nodeTypesFor(project.usecase, kinds, project.customComponents),
    [project.usecase, kinds, project.customComponents],
  );

  const currentRecord = useMemo(() => toGraphRecord(root), [root]);
  const currentModules = useMemo(
    () => (project.target && project.active ? { ...project.modules, [project.active]: currentRecord } : project.modules),
    [project.target, project.active, project.modules, currentRecord],
  );
  const currentTree = useMemo<GraphTree>(
    () => ({ graph: currentRecord, modules: currentModules }),
    [currentRecord, currentModules],
  );

  // Use a temporary scope/doc bridge so useRunController owns displayRoot without circular state.
  const preliminaryScope = useMemo(() => validScope(root, scope), [root, scope]);
  const preliminaryDoc = useMemo(() => docAt(root, preliminaryScope), [root, preliminaryScope]);

  const runs = useRunController({
    root,
    rootRef,
    doc: preliminaryDoc,
    at: preliminaryScope,
    commitRoot,
    setScope,
    currentRecord,
    currentModules,
    currentTree,
    projectTarget: project.target,
    projectPath: project.path,
    projectActive: project.active,
    projectModules: project.modules,
    readOnly,
    isLeaseReadOnly,
    isLeaseReadOnlyRef,
    saveNow: project.saveNow,
    setProjectMode: project.setMode,
    selectGraph: project.selectGraph,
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
  });

  stepEndedResetRef.current = runs.setStepEnded;
  onDocumentReplacedRef.current = runs.handleDocumentReplaced;
  onRemoteRunRef.current = runs.handleRemoteRunEvent;

  const { effectiveReadOnly, topologyReadOnly } = runs;
  const at = useMemo(() => validScope(runs.displayRoot, scope), [runs.displayRoot, scope]);
  const doc = useMemo(() => docAt(runs.displayRoot, at), [runs.displayRoot, at]);

  const setDoc = useCallback(
    (update: SetStateAction<GraphDocument>, options?: EditOptions) => {
      const current = rootRef.current;
      const inside = validScope(current, at);
      const level = docAt(current, inside);
      const edited = typeof update === 'function' ? update(level) : update;
      if (sameLevel(level, edited)) return;
      commitRoot(writeAt(current, inside, edited), options);
    },
    [at, commitRoot],
  );

  useEffect(() => {
    setPreviewNodeId(null);
  }, [project.active]);

  useEffect(() => {
    if (!effectiveReadOnly) return;
    setCodeNodeId(null);
    setNoteNodeId(null);
    setMenu(null);
  }, [effectiveReadOnly]);

  useEffect(() => {
    if (!topologyReadOnly) return;
    setCodeNodeId(null);
    setMenu(null);
  }, [topologyReadOnly]);

  useEffect(() => {
    if (!managedId) setMcpOpen(false);
  }, [managedId]);

  useEffect(() => {
    if (isLeaseReadOnly) {
      setSecretsOpen(false);
      setRenameDialogOpen(false);
    }
  }, [isLeaseReadOnly]);

  const refreshGlobalSecrets = useCallback(async () => {
    try {
      const res = await listGlobalSecrets();
      setGlobalSecretKeys(res.keys);
    } catch {
      // Keep last known keys if backend is temporarily unreachable.
    }
  }, []);

  useEffect(() => {
    void refreshGlobalSecrets();
  }, [refreshGlobalSecrets]);

  useEffect(() => {
    if (globalSecretsOpen) void refreshGlobalSecrets();
  }, [globalSecretsOpen, refreshGlobalSecrets]);

  const canvas = useCanvasActions({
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
    hasInspectedRun: runs.inspectedRun !== null,
    setScope,
    selectGraph: project.selectGraph,
    setMenu,
    setCodeNodeId,
    setNoteNodeId,
  });

  const { nodes, edges } = useMemo(() => {
    const running = new Set(localKeys(runs.counting, at));
    return {
      nodes: doc.nodes,
      edges: [
        ...doc.edges.map((e) => ({ ...e, ...WIRE_SHAPE, className: running.has(e.source) ? 'transmitting' : undefined })),
        ...(at.length === 0 ? testBindingEdges(runs.displayRoot.nodes) : []).map((e) => ({ ...e, ...WIRE_SHAPE })),
      ],
    };
  }, [doc, runs.displayRoot.nodes, runs.counting, at]);

  const heightOverrides = useMemo(() => {
    const overrides: Record<string, number> = {};
    for (const node of nodes) {
      const height = (node as typeof node & HeightResizableNode).heightOverride;
      if (typeof height === 'number' && Number.isFinite(height)) overrides[node.id] = height;
    }
    return overrides;
  }, [nodes]);

  const projectView = useMemo(
    () => ({
      graphs: project.graphs,
      active: project.active,
      interfaces: project.interfaces,
      openGraph: (graphPath: string) => void project.selectGraph(graphPath),
    }),
    [project.graphs, project.active, project.interfaces, project.selectGraph],
  );
  const graphTabs = useMemo(
    () => [MAIN_GRAPH, ...project.graphs.filter((graph) => graph !== MAIN_GRAPH)],
    [project.graphs],
  );
  const viewKey = useMemo(() => viewportKey(storageProjectKey, project.active), [storageProjectKey, project.active]);
  const initialViewport = useMemo(() => loadViewport(viewKey), [viewKey]);
  const trail = useMemo(() => scopeTrail(runs.displayRoot, at), [runs.displayRoot, at]);
  const fitViewOptions = useMemo(() => fitViewOptionsFor(at.length > 0), [at.length]);

  const flowNodes = useMemo(
    () =>
      nodes.map((n) => {
        const classes = [
          n.className,
          runs.ran.has(n.id) ? 'ran' : '',
          runs.failedShown.has(n.id) ? 'failed' : '',
          runs.busy.has(n.id) ? 'running' : '',
        ]
          .filter(Boolean)
          .join(' ');
        return classes ? { ...n, className: classes } : n;
      }),
    [nodes, runs.ran, runs.failedShown, runs.busy],
  );

  const editNote = useCallback(
    (id: string) => {
      if (!effectiveReadOnly) setNoteNodeId(id);
    },
    [effectiveReadOnly],
  );
  const openPreview = useCallback((id: string) => setPreviewNodeId(id), []);

  const calcContext = useMemo(
    () => ({
      projectId: managedId,
      projectPath: project.path,
      kinds,
      readOnly: effectiveReadOnly,
      isRunMode: runs.isRunMode,
      values: runs.shown.values,
      errors: runs.shown.errors,
      durations: runs.shown.durations,
      editNote,
      openPreview,
      running: runs.busy,
      updateNode: canvas.updateNode,
      onTriggerNode: runs.triggerNode,
      heightOverrides,
      setNodeHeight: canvas.setNodeHeight,
      entries: runs.entries,
      runTest: runs.runTest,
      canRun: runs.canRun,
    }),
    [
      managedId,
      project.path,
      kinds,
      effectiveReadOnly,
      runs.isRunMode,
      runs.shown,
      runs.busy,
      runs.triggerNode,
      runs.entries,
      runs.runTest,
      runs.canRun,
      editNote,
      openPreview,
      canvas.updateNode,
      heightOverrides,
      canvas.setNodeHeight,
    ],
  );

  const codeNode = codeNodeId ? doc.nodes.find((n) => n.id === codeNodeId && hasCode(n.data)) : undefined;
  const noteNode = noteNodeId ? doc.nodes.find((n) => n.id === noteNodeId) : undefined;
  const previewNode = previewNodeId ? doc.nodes.find((n) => n.id === previewNodeId && n.type === PREVIEW) : undefined;

  const openFileMenu = useCallback(
    (event: ReactMouseEvent<HTMLButtonElement>) => {
      const rect = event.currentTarget.getBoundingClientRect();
      const items: MenuItem[] = [
        { label: t('menu.newProject'), onSelect: () => setCreateDialog({}) },
        {
          label: t('menu.globalSecrets'),
          hint: globalSecretKeys.length > 0 ? String(globalSecretKeys.length) : undefined,
          onSelect: () => setGlobalSecretsOpen(true),
        },
      ];
      items.push({
        label: t('menu.examples'),
        onSelect: () => {},
        children: EXAMPLES.map((ex) => ({ label: ex.label, onSelect: () => openExample(ex.folder) })),
      });
      if (hasProject) items.push({ label: t('menu.home'), onSelect: goHome });
      items.push({
        label: t('app.language'),
        onSelect: () => {},
        children: LOCALES.map((entry) => ({
          label: entry.label,
          checked: locale === entry.value,
          onSelect: () => setLocale(entry.value),
        })),
      });
      setMenu({ x: rect.left, y: rect.bottom + 4, items });
    },
    [globalSecretKeys.length, openExample, goHome, hasProject, locale, t],
  );

  const projectDisplayName = project.meta?.name ?? (project.path ? folderName(project.path) : null);
  const projectDisplayTitle = project.meta ? `/projects/${project.meta.id}` : (project.path ?? undefined);
  const leaseHolderLabel = project.lease?.holder?.label ?? t('lease.unknownHost');
  const invalidateCachedRun = useCallback(() => runs.clearRunResults(), [runs.clearRunResults]);

  return (
    <CalcContext.Provider value={calcContext}>
      <div className="app">
        <EditorHeader
          hasProject={hasProject}
          managedId={managedId}
          route={route}
          projectDisplayName={projectDisplayName}
          projectDisplayTitle={projectDisplayTitle}
          projectError={project.error}
          clearProjectError={project.clearError}
          secretCount={project.secretKeys.length}
          isLeaseReadOnly={isLeaseReadOnly}
          hasInspectedRun={runs.inspectedRun !== null}
          topologyUnlocked={runs.topologyUnlocked}
          setTopologyUnlocked={runs.handleSetTopologyUnlocked}
          onOpenFileMenu={openFileMenu}
          onOpenSecrets={() => setSecretsOpen(true)}
          onOpenRename={() => setRenameDialogOpen(true)}
          onOpenCreate={setCreateDialog}
          onGoHome={goHome}
          graphTabs={graphTabs}
          availableGraphs={project.graphs}
          activeGraph={project.active}
          onSelectGraph={(graph) => void project.selectGraph(graph)}
        />
        {!hasProject && (
          <HomePage
            loading={routeBusy}
            projects={projectsList}
            recentProjects={recentProjects}
            error={routeError ?? project.error}
            onNewProject={(template, defaultName) =>
              setCreateDialog({ initialTemplate: template, initialName: defaultName })
            }
            onOpenProject={openManagedProject}
            onDeleteProject={handleDeleteProject}
            onOpenExample={openExample}
            onClearError={() => {
              setRouteError(null);
              project.clearError();
            }}
          />
        )}
        {hasProject && (
          <main
            className="canvas"
            onMouseMove={(e) => {
              canvas.pointer.current = { x: e.clientX, y: e.clientY };
            }}
            onMouseLeave={() => {
              canvas.pointer.current = null;
            }}
          >
            <CanvasBanners
              managedId={managedId}
              mcpOpen={mcpOpen}
              onOpenMcp={() => setMcpOpen(true)}
              hasInspectedRun={runs.inspectedRun !== null}
              inspectedRunId={runs.inspectedRun?.run.id ?? null}
              onExitInspectedRun={runs.exitInspectedRun}
              trail={trail}
              at={at}
              onGoTo={canvas.goTo}
              readOnly={readOnly}
              isLeaseReadOnly={isLeaseReadOnly}
              effectiveReadOnly={effectiveReadOnly}
              projectMode={project.mode}
              topologyUnlocked={runs.topologyUnlocked}
              onLockTopology={() => void runs.saveAndEnterRunMode()}
              onEndRunMode={runs.enterEditMode}
              route={route}
              routeRunId={routeRunId}
              leaseHolderLabel={leaseHolderLabel}
              onForkExample={(template, name) => setCreateDialog({ initialTemplate: template, initialName: name })}
              activeRun={runs.activeRun}
              controlBusy={runs.controlBusy}
              pendingCount={runs.pending.size}
              stepEnded={runs.stepEnded}
              hasFailed={runs.hasFailed}
              onAdvanceMain={runs.advanceMain}
              onRetryFailed={() => void runs.retryFailed()}
              projectRuns={runs.projectRuns}
              onRefreshRuns={() => void runs.refreshProjectRuns()}
              onInspectRun={(item) => void runs.inspectHistoricalRun(item)}
            />
            <ProjectContext.Provider value={projectView}>
              <ReactFlow
                key={viewKey}
                nodes={flowNodes}
                edges={edges}
                nodeTypes={flowNodeTypes}
                edgeTypes={edgeTypes}
                onNodesChange={canvas.onNodesChange}
                onEdgesChange={canvas.onEdgesChange}
                onConnect={canvas.onConnect}
                isValidConnection={canvas.isValidConnection}
                connectionRadius={48}
                connectionLineType={ConnectionLineType.SmoothStep}
                onNodeDoubleClick={canvas.onNodeDoubleClick}
                onNodeContextMenu={(event, node) => canvas.openMenu(event, node.id)}
                onSelectionContextMenu={(event) => canvas.openMenu(event)}
                onPaneContextMenu={(event) => canvas.openMenu(event)}
                nodesDraggable={!topologyReadOnly}
                nodesConnectable={!topologyReadOnly}
                edgesReconnectable={!topologyReadOnly}
                selectionOnDrag
                panOnDrag={[1, 2]}
                deleteKeyCode={topologyReadOnly ? null : ['Delete']}
                defaultViewport={initialViewport ?? undefined}
                minZoom={0.25}
                maxZoom={2}
                fitView={initialViewport === null}
                fitViewOptions={fitViewOptions}
                onMove={(_, viewport) => {
                  if (at.length === 0) saveViewport(viewKey, viewport);
                }}
              >
                <Background />
                <Controls position="top-right" orientation="horizontal" fitViewOptions={fitViewOptions}>
                  <ControlButton
                    title={t('app.arrangeTitle')}
                    aria-label={t('app.arrange')}
                    onClick={canvas.arrangeNodes}
                    disabled={topologyReadOnly || doc.nodes.length < 2}
                  >
                    <svg viewBox="0 0 12 12" aria-hidden="true">
                      <rect x="0" y="4.5" width="3" height="3" />
                      <rect x="4.5" y="1" width="3" height="3" />
                      <rect x="4.5" y="8" width="3" height="3" />
                      <rect x="9" y="4.5" width="3" height="3" />
                    </svg>
                  </ControlButton>
                </Controls>
                <HoldTracker isCandidate={canvas.isHoldCandidate} latest={canvas.holdLatest} />
              </ReactFlow>
            </ProjectContext.Provider>
          </main>
        )}
        <EditorDialogs
          menu={menu}
          onCloseMenu={canvas.closeMenu}
          createDialog={createDialog}
          onCreateProject={handleCreateProject}
          onCloseCreateDialog={() => setCreateDialog(null)}
          globalSecretsOpen={globalSecretsOpen}
          globalSecretKeys={globalSecretKeys}
          onGlobalSecretKeysChange={setGlobalSecretKeys}
          onCloseGlobalSecrets={() => setGlobalSecretsOpen(false)}
          secretsOpen={secretsOpen}
          managedId={managedId}
          isLeaseReadOnly={isLeaseReadOnly}
          projectDisplayName={projectDisplayName}
          projectSecretKeys={project.secretKeys}
          onSetProjectSecret={project.setSecret}
          onDeleteProjectSecret={project.removeSecret}
          onCloseSecrets={() => setSecretsOpen(false)}
          onInvalidateCachedRun={invalidateCachedRun}
          renameDialogOpen={renameDialogOpen}
          onRenameProject={project.renameProject}
          onCloseRenameDialog={() => setRenameDialogOpen(false)}
          mcpOpen={mcpOpen}
          onCloseMcp={() => setMcpOpen(false)}
          codeNode={codeNode}
          noteNode={noteNode}
          previewNode={previewNode}
          topologyReadOnly={topologyReadOnly}
          effectiveReadOnly={effectiveReadOnly}
          kinds={kinds}
          shownValues={runs.shown.values}
          onUpdateNode={canvas.updateNode}
          onCloseCodeNode={() => setCodeNodeId(null)}
          onCloseNoteNode={() => setNoteNodeId(null)}
          onClosePreviewNode={() => setPreviewNodeId(null)}
          alertText={alertText}
          onCloseAlert={() => setAlertText(null)}
          confirmReset={runs.confirmReset}
          activeRun={runs.activeRun}
          onPerformReset={runs.performReset}
          onCancelReset={() => runs.setConfirmReset(false)}
        />
      </div>
    </CalcContext.Provider>
  );
}

export function App() {
  return (
    <Tooltip.Provider delayDuration={120}>
      <ReactFlowProvider>
        <Editor />
      </ReactFlowProvider>
    </Tooltip.Provider>
  );
}
