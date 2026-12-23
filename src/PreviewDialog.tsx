import { useEffect } from 'react';
import { displayValue, type CalcValue, type PreviewFormat } from './calc/calc';
import { isPreviewFormat, previewDocumentHtml, previewUrl, URL_PREVIEW_SANDBOX } from './preview';
import { useI18n } from './i18n';

// Large, independent view of a preview node's content. Inline Markdown/HTML uses the same sandboxed iframe as the
// node; a URL is loaded directly in a sandboxed frame as well.
export function PreviewDialog({
  label,
  value,
  format,
  onClose,
}: {
  label: string;
  value: CalcValue;
  format: PreviewFormat;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const resolvedFormat = isPreviewFormat(format) ? format : 'markdown';
  const text = value === undefined ? undefined : typeof value === 'string' ? value : displayValue(value);
  const sourceUrl = previewUrl(text);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div
        className="dialog preview-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('preview.dialogTitle', { label })}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="dialog-header">
          <strong>{label}</strong>
          <button type="button" className="dialog-close" onClick={onClose} aria-label={t('common.close')} autoFocus>
            ×
          </button>
        </header>
        <div className="preview-dialog-body">
          {sourceUrl !== undefined ? (
            <iframe
              className="preview-dialog-frame"
              title={t('calc.previewContentTitle', { label })}
              sandbox={URL_PREVIEW_SANDBOX}
              src={sourceUrl}
              referrerPolicy="no-referrer"
            />
          ) : text === undefined || text === '' ? (
            <div className="preview-empty preview-dialog-empty">
              {text === '' ? t('calc.empty') : t('calc.noOutput')}
            </div>
          ) : resolvedFormat === 'text' ? (
            <pre className="preview-dialog-text">{text}</pre>
          ) : (
            <iframe
              className="preview-dialog-frame"
              title={t('calc.previewContentTitle', { label })}
              sandbox=""
              srcDoc={previewDocumentHtml(text, resolvedFormat)}
            />
          )}
        </div>
      </div>
    </div>
  );
}
