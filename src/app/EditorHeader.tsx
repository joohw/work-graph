import type { MouseEvent as ReactMouseEvent } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { HistoryIcon, LayerIcon, McpIcon, PauseIcon, PlayIcon, ResetIcon, StepIcon, StopIcon } from '../PlaybackIcons';
import type { PersistentRun } from '../calc/api';
import { EXAMPLES } from '../examples';
import { graphName } from '../graph/name';
import { useI18n } from '../i18n';
import { MAIN_GRAPH } from '../project/useProject';
import type { AppRoute } from '../route';
import { formatRunDuration, formatRunTime, type ActiveRunState, type StepUnit } from './editorUtils';

interface EditorHeaderProps {
  hasProject: boolean;
  managedId: string | null;
  route: AppRoute;
  projectDisplayName: string | null;
  projectDisplayTitle: string | undefined;
  projectError: string | null;
  clearProjectError: () => void;
  secretCount: number;
  isLeaseReadOnly: boolean;
  effectiveReadOnly: boolean;
  hasInspectedRun: boolean;
  inspectedRunId: string | null;
  topologyUnlocked: boolean;
  setTopologyUnlocked: (next: boolean | ((cur: boolean) => boolean)) => void;
  mcpOpen: boolean;
  onOpenMcp: () => void;
  onOpenFileMenu: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  onOpenSecrets: () => void;
  onOpenRename: () => void;
  onOpenCreate: (opts: { initialTemplate?: string; initialName?: string }) => void;
  onGoHome: () => void;
  graphTabs: readonly string[];
  availableGraphs: readonly string[];
  activeGraph: string | null;
  onSelectGraph: (graph: string) => void;
  activeRun: ActiveRunState | null;
  controlBusy: boolean;
  pendingCount: number;
  hasRunState: boolean;
  stepEnded: boolean;
  onTogglePause: () => void;
  onPlayMain: () => void;
  onAdvanceMain: (unit: StepUnit) => void;
  onStopCurrentRun: () => void;
  onRequestReset: () => void;
  projectRuns: readonly PersistentRun[];
  onRefreshRuns: () => void;
  onInspectRun: (run: PersistentRun) => void;
}

export function EditorHeader({
  hasProject,
  managedId,
  route,
  projectDisplayName,
  projectDisplayTitle,
  projectError,
  clearProjectError,
  secretCount,
  isLeaseReadOnly,
  effectiveReadOnly,
  hasInspectedRun,
  inspectedRunId,
  topologyUnlocked,
  setTopologyUnlocked,
  mcpOpen,
  onOpenMcp,
  onOpenFileMenu,
  onOpenSecrets,
  onOpenRename,
  onOpenCreate,
  onGoHome,
  graphTabs,
  availableGraphs,
  activeGraph,
  onSelectGraph,
  activeRun,
  controlBusy,
  pendingCount,
  hasRunState,
  stepEnded,
  onTogglePause,
  onPlayMain,
  onAdvanceMain,
  onStopCurrentRun,
  onRequestReset,
  projectRuns,
  onRefreshRuns,
  onInspectRun,
}: EditorHeaderProps) {
  const { t } = useI18n();

  return (
    <header className="app-header">
      <div className="title-bar">
        <div className="title-left">
          <button type="button" className="app-title" aria-haspopup="menu" onClick={onOpenFileMenu}>
            work-graph
          </button>
          {projectDisplayName && (
            <>
              <span className="title-separator" aria-hidden="true">
                /
              </span>
              <DropdownMenu.Root modal={false}>
                <DropdownMenu.Trigger asChild>
                  <button type="button" className="project-menu-trigger" title={projectDisplayTitle}>
                    <span className="project-menu-name">{projectDisplayName}</span>
                    <svg
                      className="menu-chevron"
                      width="12"
                      height="12"
                      viewBox="0 0 12 12"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M3 4.5 6 7.5 9 4.5" />
                    </svg>
                  </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content className="context-menu project-menu" side="bottom" align="start" sideOffset={6}>
                    {managedId ? (
                      <>
                        <DropdownMenu.Item
                          className="context-menu-item"
                          disabled={isLeaseReadOnly}
                          onSelect={onOpenSecrets}
                        >
                          <span>{t('menu.secrets')}</span>
                          <kbd>{secretCount}</kbd>
                        </DropdownMenu.Item>
                        <DropdownMenu.Item
                          className="context-menu-item"
                          disabled={isLeaseReadOnly}
                          onSelect={onOpenRename}
                        >
                          <span>{t('menu.renameProject')}</span>
                        </DropdownMenu.Item>
                        <DropdownMenu.Separator className="context-menu-separator" />
                        <DropdownMenu.Item
                          className="context-menu-item"
                          disabled={isLeaseReadOnly || hasInspectedRun}
                          onSelect={() => setTopologyUnlocked((v) => !v)}
                        >
                          <span>{t('menu.editTopology')}</span>
                          <kbd>{topologyUnlocked ? '✓' : t('menu.runModeBadge')}</kbd>
                        </DropdownMenu.Item>
                      </>
                    ) : route.kind === 'example' ? (
                      <>
                        <DropdownMenu.Item className="context-menu-item" disabled>
                          <span>{t('menu.secrets')}</span>
                          <kbd>{t('project.readOnly')}</kbd>
                        </DropdownMenu.Item>
                        <DropdownMenu.Item
                          className="context-menu-item"
                          onSelect={() => {
                            const ex = EXAMPLES.find((item) => item.folder === route.name);
                            onOpenCreate({ initialTemplate: route.name, initialName: ex?.label ?? route.name });
                          }}
                        >
                          <span>{t('project.fork')}</span>
                        </DropdownMenu.Item>
                      </>
                    ) : (
                      <>
                        <DropdownMenu.Item className="context-menu-item" disabled>
                          <span>{t('menu.secrets')}</span>
                          <kbd>{t('project.localFolder')}</kbd>
                        </DropdownMenu.Item>
                        <DropdownMenu.Item
                          className="context-menu-item"
                          disabled={hasInspectedRun}
                          onSelect={() => setTopologyUnlocked((v) => !v)}
                        >
                          <span>{t('menu.editTopology')}</span>
                          <kbd>{topologyUnlocked ? '✓' : t('menu.runModeBadge')}</kbd>
                        </DropdownMenu.Item>
                        <DropdownMenu.Item className="context-menu-item" onSelect={onGoHome}>
                          <span>{t('menu.home')}</span>
                        </DropdownMenu.Item>
                      </>
                    )}
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            </>
          )}
          {hasProject && !effectiveReadOnly && topologyUnlocked && (
            <button
              type="button"
              className="project-action-btn"
              title={t('menu.lockTopologyHint')}
              onClick={() => setTopologyUnlocked(false)}
            >
              {t('menu.topologyEditing')}
            </button>
          )}
          {projectError && (
            <span className="project-error-badge" title={projectError} onClick={clearProjectError}>
              {projectError}
            </span>
          )}
        </div>
        <div className="title-right">
          <button
            type="button"
            className={`mcp-btn${mcpOpen ? ' active' : ''}`}
            onClick={onOpenMcp}
            title={t('mcp.buttonTitle')}
          >
            <McpIcon />
            <span>{t('mcp.button')}</span>
          </button>
        </div>
      </div>
      {hasProject && (
        <div className="file-bar">
          <nav className="file-panel" aria-label={t('app.graphFiles')}>
            {graphTabs.map((graph) => {
              const available = availableGraphs.includes(graph);
              const isMain = graph === MAIN_GRAPH;
              return (
                <button
                  key={graph}
                  type="button"
                  className={`file-tab${isMain ? ' pinned' : ''}`}
                  aria-pressed={activeGraph === graph}
                  disabled={!available}
                  title={graph}
                  onClick={() => {
                    if (available) onSelectGraph(graph);
                  }}
                >
                  {graphName(graph)}
                </button>
              );
            })}
          </nav>
          <div className="toolbar playback" role="group" aria-label={t('app.playbackGroup')}>
            <button
              type="button"
              className={`play${activeRun?.status === 'paused' ? ' paused' : ''}`}
              onClick={() => {
                if (activeRun) onTogglePause();
                else onPlayMain();
              }}
              disabled={isLeaseReadOnly || controlBusy || (!activeRun && pendingCount > 0)}
              aria-busy={controlBusy || activeRun?.status === 'running'}
              aria-label={
                activeRun
                  ? activeRun.status === 'paused'
                    ? t('app.resume')
                    : t('app.pause')
                  : pendingCount > 0
                    ? t('app.running')
                    : hasRunState
                      ? t('app.runAgain')
                      : t('app.play')
              }
              title={
                isLeaseReadOnly
                  ? t('lease.viewerReadOnlyHint')
                  : activeRun
                    ? activeRun.status === 'paused'
                      ? t('app.resume')
                      : t('app.pause')
                    : pendingCount > 0
                      ? t('app.running')
                      : hasRunState
                        ? t('app.runAgain')
                        : t('app.play')
              }
            >
              {activeRun?.status === 'running' ? <PauseIcon /> : <PlayIcon />}
            </button>
            <button
              type="button"
              className="step"
              onClick={() => onAdvanceMain('node')}
              disabled={
                isLeaseReadOnly ||
                controlBusy ||
                stepEnded ||
                (activeRun ? activeRun.status !== 'paused' : pendingCount > 0)
              }
              aria-busy={controlBusy}
              aria-label={t('app.step')}
              title={isLeaseReadOnly ? t('lease.viewerReadOnlyHint') : t('app.step')}
            >
              <StepIcon />
            </button>
            <button
              type="button"
              className="layer"
              onClick={() => onAdvanceMain('layer')}
              disabled={
                isLeaseReadOnly ||
                controlBusy ||
                stepEnded ||
                (activeRun ? activeRun.status !== 'paused' : pendingCount > 0)
              }
              aria-busy={controlBusy}
              aria-label={t('app.stepLayer')}
              title={isLeaseReadOnly ? t('lease.viewerReadOnlyHint') : t('app.stepLayer')}
            >
              <LayerIcon />
            </button>
            {activeRun ? (
              <button
                type="button"
                className="stop"
                onClick={onStopCurrentRun}
                disabled={isLeaseReadOnly || controlBusy}
                aria-label={t('app.stop')}
                title={isLeaseReadOnly ? t('lease.viewerReadOnlyHint') : t('app.stopTitle')}
              >
                <StopIcon />
              </button>
            ) : (
              <button
                type="button"
                className="reset"
                onClick={onRequestReset}
                disabled={isLeaseReadOnly || !hasRunState}
                aria-label={t('app.reset')}
                title={isLeaseReadOnly ? t('lease.viewerReadOnlyHint') : t('app.resetTitle')}
              >
                <ResetIcon />
              </button>
            )}
            <DropdownMenu.Root
              modal={false}
              onOpenChange={(open) => {
                if (open) onRefreshRuns();
              }}
            >
              <DropdownMenu.Trigger asChild>
                <button
                  type="button"
                  className={`runs-history-btn${hasInspectedRun ? ' active' : ''}`}
                  title={t('runs.history')}
                >
                  <HistoryIcon />
                  <span>{t('runs.history')}</span>
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content className="context-menu runs-menu" side="bottom" align="end" sideOffset={6}>
                  {projectRuns.length === 0 ? (
                    <div className="runs-menu-empty">{t('runs.empty')}</div>
                  ) : (
                    projectRuns.slice(0, 20).map((item) => {
                      const duration = formatRunDuration(item);
                      const isInspected = inspectedRunId === item.id;
                      return (
                        <DropdownMenu.Item
                          key={item.id}
                          className={`context-menu-item runs-menu-item${isInspected ? ' selected' : ''}`}
                          onSelect={() => onInspectRun(item)}
                        >
                          <span className="runs-menu-main">
                            <span className={`run-dot status-${item.status}`} aria-hidden="true" />
                            <span className="runs-menu-title">
                              {t(`runs.mode.${item.mode}`)} · {t(`runs.status.${item.status}`)}
                            </span>
                            {item.graphPath && item.graphPath !== MAIN_GRAPH && (
                              <span className="runs-menu-graph">{graphName(item.graphPath)}</span>
                            )}
                          </span>
                          <span className="runs-menu-meta">
                            {duration ? `${duration} · ` : ''}
                            {formatRunTime(item.startedAt ?? item.createdAt)}
                          </span>
                        </DropdownMenu.Item>
                      );
                    })
                  )}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        </div>
      )}
    </header>
  );
}
