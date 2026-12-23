import { useEffect } from 'react';
import type { CalcValue } from './calc';
import { useI18n } from '../i18n';

// Editor for the code of one exec node. Changes go straight to the document through onChange.
export function CodeDialog({
  code,
  output,
  onChange,
  onClose,
}: {
  code: string;
  output: CalcValue;
  onChange: (code: string) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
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
        className="dialog dialog-code"
        role="dialog"
        aria-modal="true"
        aria-label={t('code.title')}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="dialog-header">
          <strong>{t('code.title')}</strong>
          <span className="muted">{t('code.hint')}</span>
          <button type="button" className="dialog-close" onClick={onClose} aria-label={t('common.close')}>
            ×
          </button>
        </header>
        <div className="code-dialog-body">
          <textarea
            className="code-editor"
            value={code}
            wrap="off"
            spellCheck={false}
            onChange={(e) => onChange(e.target.value)}
          />
          <div className="code-dialog-output">
            <span className="muted">{t('code.lastOutput')}</span>
            <output>{output === undefined ? '—' : String(output)}</output>
          </div>
        </div>
      </div>
    </div>
  );
}
