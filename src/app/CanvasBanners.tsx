import { EXAMPLES } from '../examples';
import { useI18n } from '../i18n';
import type { AppRoute } from '../route';

interface TrailStep {
  id: string;
  label: string;
}

interface CanvasBannersProps {
  hasInspectedRun: boolean;
  onExitInspectedRun: () => void;
  trail: readonly TrailStep[];
  at: readonly string[];
  onGoTo: (scope: string[]) => void;
  readOnly: boolean;
  isLeaseReadOnly: boolean;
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
}

export function CanvasBanners({
  hasInspectedRun,
  onExitInspectedRun,
  trail,
  at,
  onGoTo,
  readOnly,
  isLeaseReadOnly,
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
}: CanvasBannersProps) {
  const { t } = useI18n();

  return (
    <>
      {trail.length > 0 && (
        <div className="canvas-top-left">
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
        </div>
      )}
      {hasInspectedRun && (
        <div className="run-snapshot-banner" role="status">
          <span>{t('runs.viewing')}</span>
          <button type="button" className="run-snapshot-back" onClick={onExitInspectedRun}>
            {t('runs.backToEditor')}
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
