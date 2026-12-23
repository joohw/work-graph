import { useContext } from 'react';
import { Position, type NodeProps } from '@xyflow/react';
import { CalcContext } from './calc/context';
import { displayValue, PREVIEW, type PreviewData, type PreviewFormat } from './calc/calc';
import { NodeElapsed, NodeError, RunningBadge } from './calc/CalcNodes';
import { PixelIcon } from './calc/PixelIcon';
import { PortHandle } from './calc/PortHandle';
import { NodeHeightHandle } from './calc/NodeHeightHandle';
import { isPreviewFormat, previewDocumentHtml, previewUrl, URL_PREVIEW_SANDBOX } from './preview';
import { useI18n } from './i18n';

// 预览: renders a text input as Markdown, plain text, or HTML. An input that is a full http(s) URL is shown as that
// page instead. It is a sink node (no output handle) and uses sandboxed iframes so scripts and page styles stay isolated.
export function PreviewNode({ id, data }: NodeProps) {
  const { values, running, openPreview, heightOverrides } = useContext(CalcContext);
  const { t } = useI18n();
  const d = data as Partial<PreviewData>;
  const format: PreviewFormat = isPreviewFormat(d.format) ? d.format : 'markdown';
  const raw = values[id];
  const text = raw === undefined ? undefined : typeof raw === 'string' ? raw : displayValue(raw);
  const isRunning = running.has(id);
  const label = d.label ?? t('kind.preview');
  const sourceUrl = previewUrl(text);
  const hasContent = sourceUrl !== undefined || (text !== undefined && text !== '');
  const heightOverride = heightOverrides[id];

  return (
    <div
      className={`calc-node preview-node${isRunning ? ' running' : ''}`}
      aria-busy={isRunning}
      style={heightOverride !== undefined ? { minHeight: heightOverride } : undefined}
    >
      <PortHandle
        nodeId={id}
        nodeType={PREVIEW}
        id="in"
        type="target"
        position={Position.Left}
        portLabel="in"
        portType="text"
      />
      <div className="preview-head">
        <span className="calc-title">
          <PixelIcon kind={PREVIEW} />
          {label}
        </span>
        <RunningBadge running={isRunning} />
        <NodeElapsed id={id} />
      </div>
      <div className="preview-body">
        {sourceUrl !== undefined ? (
          <iframe
            className="preview-frame"
            title={t('calc.previewContentTitle', { label })}
            sandbox={URL_PREVIEW_SANDBOX}
            src={sourceUrl}
            referrerPolicy="no-referrer"
          />
        ) : text === undefined || text === '' ? (
          <div className="preview-empty">{text === '' ? t('calc.empty') : t('calc.connectPreview')}</div>
        ) : format === 'text' ? (
          <pre className="preview-text">{text}</pre>
        ) : (
          <iframe
            className="preview-frame"
            title={t('calc.previewContentTitle', { label })}
            sandbox=""
            srcDoc={previewDocumentHtml(text, format)}
          />
        )}
        {hasContent && (
          <button
            type="button"
            className="nodrag calc-clear preview-expand"
            onClick={() => openPreview(id)}
            aria-label={t('preview.openLarge')}
            title={t('preview.openLarge')}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M8 3H5a2 2 0 0 0-2 2v3" />
              <path d="M21 8V5a2 2 0 0 0-2-2h-3" />
              <path d="M3 16v3a2 2 0 0 0 2 2h3" />
              <path d="M16 21h3a2 2 0 0 0 2-2v-3" />
            </svg>
          </button>
        )}
      </div>
      <NodeError id={id} />
      <NodeHeightHandle id={id} minHeight={1} />
    </div>
  );
}
