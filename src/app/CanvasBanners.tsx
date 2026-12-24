import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { EditIcon, HistoryIcon, LayerIcon, PauseIcon, PlayIcon, ResetIcon, StepIcon, StopIcon } from '../PlaybackIcons';
import type { PersistentRun } from '../calc/api';
import { EXAMPLES } from '../examples';
import { graphName } from '../graph/name';
import { useI18n } from '../i18n';
import { MAIN_GRAPH } from '../project/useProject';
import type { AppRoute } from '../route';
import { formatRunDuration, formatRunTime, type ActiveRunState, type StepUnit } from './editorUtils';

interface TrailStep {
  id: string;
  label: string;
}

interface CanvasBannersProps {
  hasInspectedRun: boolean;
  inspectedRunId: string | null;
  onExitInspectedRun: () => void;
  trail: readonly TrailStep[];
  at: readonly string[];
  onGoTo: (scope: string[]) => void;
  readOnly: boolean;
  isLeaseReadOnly: boolean;
  effectiveReadOnly: boolean;
  topologyUnlocked: boolean;
  onToggleTopology: () => void;
  onLockTopology: () => void;
  route: AppRoute;
  routeRunId: string | undefined;
  leaseHolderLabel: string;
  requestingEdit: boolean;
  isMyPendingRequest: boolean;
  pendingRequestLabel: string | undefined;
  leaseNotice: string | null;
  onForkExample: (template: string, name: string) => void;
  onRequestEdit: () => void;
  onClearLeaseNotice: () => void;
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

export function CanvasBanners({
  hasInspectedRun,
  inspectedRunId,
  onExitInspectedRun,
  trail,
  at,
  onGoTo,
  readOnly,
  isLeaseReadOnly,
  effectiveReadOnly,
  topologyUnlocked,
  onToggleTopology,
  onLockTopology,
  route,
  routeRunId,
  leaseHolderLabel,
  requestingEdit,
  isMyPendingRequest,
  pendingRequestLabel,
  leaseNotice,
  onForkExample,
  onRequestEdit,
  onClearLeaseNotice,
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
}: CanvasBannersProps) {
  const { t } = useI18n();

  return (
    <>
      <div className="canvas-top-left">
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
          <button
            type="button"
            className="edit"
            aria-pressed={topologyUnlocked}
            disabled={effectiveReadOnly}
            onClick={onToggleTopology}
            aria-label={t('menu.editTopology')}
            title={
              isLeaseReadOnly
                ? t('lease.viewerReadOnlyHint')
                : readOnly
                  ? t('project.readOnlyTitle')
                  : topologyUnlocked
                    ? t('menu.lockTopologyHint')
                    : t('menu.editTopology')
            }
          >
            <EditIcon />
          </button>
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
              <DropdownMenu.Content className="context-menu runs-menu" side="bottom" align="start" sideOffset={6}>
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
        {trail.length > 0 && (
          <nav className="scope-trail" aria-label={t('app.clusterPath')}>
            <button type="button" onClick={() => onGoTo([])}>
              {t('app.topLevel')}
            </button>
            {trail.map((step, i) => (
              <span key={step.id} className="scope-step">
                <span aria-hidden="true">›</span>
                <button type="button" onClick={() => onGoTo(at.slice(0, i + 1))} disabled={i === trail.length - 1}>
                  {step.label === 'Cluster' || step.label === '集群' ? t('kind.cluster') : step.label}
                </button>
              </span>
            ))}
          </nav>
        )}
      </div>
      {hasInspectedRun && (
        <div className="run-snapshot-banner" role="status">
          <span>{t('runs.viewing')}</span>
          <button type="button" className="run-snapshot-back" onClick={onExitInspectedRun}>
            {t('runs.backToEditor')}
          </button>
        </div>
      )}
      {!effectiveReadOnly && topologyUnlocked && !hasInspectedRun && !routeRunId && (
        <div className="canvas-readonly-banner canvas-editing-banner" role="status" title={t('menu.lockTopologyHint')}>
          <span className="canvas-readonly-text">{t('menu.editingMode')}</span>
          <button type="button" className="canvas-readonly-action" onClick={onLockTopology}>
            {t('menu.exitEdit')}
          </button>
        </div>
      )}
      {(readOnly || isLeaseReadOnly) && !hasInspectedRun && !routeRunId && (
        <div
          className="canvas-readonly-banner"
          role="status"
          title={readOnly && !isLeaseReadOnly ? t('project.readOnlyTitle') : undefined}
        >
          <span className="canvas-readonly-text">
            {isLeaseReadOnly ? (
              <>
                {t('project.readOnly')}
                <span className="canvas-readonly-sep" aria-hidden="true">
                  |
                </span>
                <span>{t('lease.controlledBy', { label: leaseHolderLabel })}</span>
              </>
            ) : route.kind === 'example' ? (
              t('project.readOnlyExample')
            ) : (
              t('project.readOnly')
            )}
          </span>
          {readOnly && !isLeaseReadOnly && route.kind === 'example' && (
            <button
              type="button"
              className="canvas-readonly-action"
              onClick={() => {
                const ex = EXAMPLES.find((item) => item.folder === route.name);
                onForkExample(route.name, ex?.label ?? route.name);
              }}
            >
              {t('project.fork')}
            </button>
          )}
          {isLeaseReadOnly && (
            <button
              type="button"
              className="canvas-readonly-action"
              disabled={requestingEdit || isMyPendingRequest}
              onClick={onRequestEdit}
            >
              {requestingEdit
                ? t('lease.requesting')
                : isMyPendingRequest
                  ? t('lease.requestedWaiting', { label: pendingRequestLabel ?? '' })
                  : t('lease.requestEdit')}
            </button>
          )}
          {isLeaseReadOnly && leaseNotice && (
            <button type="button" className="canvas-readonly-notice" onClick={onClearLeaseNotice}>
              {leaseNotice}
            </button>
          )}
        </div>
      )}
    </>
  );
}
