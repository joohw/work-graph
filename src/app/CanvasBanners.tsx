import { useEffect, useState } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { HistoryIcon, McpIcon, PlayIcon, StepIcon } from '../PlaybackIcons';
import type { PersistentRun } from '../calc/api';
import { EXAMPLES } from '../examples';
import { graphName } from '../graph/name';
import { useI18n } from '../i18n';
import type { ProjectMode } from '../project/api';
import { MAIN_GRAPH } from '../project/useProject';
import type { AppRoute } from '../route';
import { formatRunDuration, formatRunTime, type ActiveRunState, type StepUnit } from './editorUtils';

interface TrailStep {
  id: string;
  label: string;
}

interface CanvasBannersProps {
  managedId: string | null;
  mcpOpen: boolean;
  onOpenMcp: () => void;
  hasInspectedRun: boolean;
  inspectedRunId: string | null;
  onExitInspectedRun: () => void;
  trail: readonly TrailStep[];
  at: readonly string[];
  onGoTo: (scope: string[]) => void;
  readOnly: boolean;
  isLeaseReadOnly: boolean;
  effectiveReadOnly: boolean;
  projectMode: ProjectMode;
  topologyUnlocked: boolean;
  onLockTopology: () => void;
  onEndRunMode: () => void;
  route: AppRoute;
  routeRunId: string | undefined;
  leaseHolderLabel: string;
  onForkExample: (template: string, name: string) => void;
  activeRun: ActiveRunState | null;
  controlBusy: boolean;
  pendingCount: number;
  stepEnded: boolean;
  hasFailed: boolean;
  onAdvanceMain: (unit: StepUnit) => void;
  onRetryFailed: () => void;
  projectRuns: readonly PersistentRun[];
  onRefreshRuns: () => void;
  onInspectRun: (run: PersistentRun) => void;
}

export function CanvasBanners({
  managedId,
  mcpOpen,
  onOpenMcp,
  hasInspectedRun,
  inspectedRunId,
  onExitInspectedRun,
  trail,
  at,
  onGoTo,
  readOnly,
  isLeaseReadOnly,
  effectiveReadOnly,
  projectMode,
  topologyUnlocked,
  onLockTopology,
  onEndRunMode,
  route,
  routeRunId,
  leaseHolderLabel,
  onForkExample,
  activeRun,
  controlBusy,
  pendingCount,
  stepEnded,
  hasFailed,
  onAdvanceMain,
  onRetryFailed,
  projectRuns,
  onRefreshRuns,
  onInspectRun,
}: CanvasBannersProps) {
  const { t } = useI18n();
  const runsDisabled = readOnly || isLeaseReadOnly || topologyUnlocked;
  const [runsOpen, setRunsOpen] = useState(false);
  useEffect(() => {
    if (runsDisabled) setRunsOpen(false);
  }, [runsDisabled]);
  const stepDisabled =
    isLeaseReadOnly || controlBusy || stepEnded || (activeRun ? activeRun.status !== 'paused' : pendingCount > 0);
  const continueDisabled =
    isLeaseReadOnly ||
    controlBusy ||
    (activeRun ? activeRun.status !== 'paused' : pendingCount > 0 || (stepEnded && !hasFailed));
  const stepControls = (
    <>
      <button
        type="button"
        className="canvas-readonly-action canvas-banner-step"
        onClick={onRetryFailed}
        disabled={continueDisabled}
        aria-busy={controlBusy}
        title={isLeaseReadOnly ? t('lease.viewerReadOnlyHint') : t('app.continueTitle')}
      >
        <PlayIcon />
        <span>{t('app.continue')}</span>
      </button>
      <button
        type="button"
        className="canvas-readonly-action canvas-banner-step"
        onClick={() => onAdvanceMain('node')}
        disabled={stepDisabled}
        aria-busy={controlBusy}
        title={isLeaseReadOnly ? t('lease.viewerReadOnlyHint') : t('app.step')}
      >
        <StepIcon />
        <span>{t('app.step')}</span>
      </button>
    </>
  );

  return (
    <>
      <div className="canvas-top-left">
        <div className="toolbar playback" role="group" aria-label={t('runs.history')}>
          {managedId && (
            <button
              type="button"
              className={`mcp-btn${mcpOpen ? ' active' : ''}`}
              onClick={onOpenMcp}
              title={t('mcp.buttonTitle')}
            >
              <McpIcon />
              <span>{t('mcp.button')}</span>
            </button>
          )}
          <DropdownMenu.Root
            modal={false}
            open={runsOpen && !runsDisabled}
            onOpenChange={(open) => {
              if (runsDisabled) {
                setRunsOpen(false);
                return;
              }
              setRunsOpen(open);
              if (open) onRefreshRuns();
            }}
          >
            <DropdownMenu.Trigger asChild>
              <button
                type="button"
                className={`runs-history-btn${hasInspectedRun ? ' active' : ''}`}
                disabled={runsDisabled}
                title={
                  isLeaseReadOnly
                    ? t('lease.viewerReadOnlyHint')
                    : runsDisabled
                      ? t('runs.runModeOnlyHint')
                      : t('runs.history')
                }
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
            {t('menu.saveAndRun')}
          </button>
        </div>
      )}
      {!effectiveReadOnly && !topologyUnlocked && !hasInspectedRun && !routeRunId && (
        <div className="canvas-readonly-banner canvas-running-banner" role="status">
          <span className="canvas-readonly-text">{t('menu.runningMode')}</span>
          {stepControls}
          <button type="button" className="canvas-readonly-action" onClick={onEndRunMode}>
            {t('menu.endRun')}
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
                {projectMode === 'run' ? t('lease.observingRun') : t('lease.observingEdit')}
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
        </div>
      )}
    </>
  );
}
