import { useEffect } from 'react';
import { useI18n } from './i18n';

// Message box in place of the browser's alert. It closes with its button, Enter or Escape.
export function AlertDialog({ message, onClose }: { message: string; onClose: () => void }) {
  const { t } = useI18n();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="dialog-backdrop">
      <div
        className="alert-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-label={t('alert.title')}
        aria-describedby="alert-message"
      >
        <p id="alert-message" className="alert-message">
          {message}
        </p>
        <div className="alert-actions">
          <button type="button" autoFocus onClick={onClose}>
            {t('common.confirm')}
          </button>
        </div>
      </div>
    </div>
  );
}

// Confirmation box for destructive actions such as clearing cached run results. Escape or clicking the backdrop cancels.
export function ConfirmDialog({
  message,
  confirmLabel,
  cancelLabel,
  onConfirm,
  onCancel,
}: {
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <div className="dialog-backdrop" onClick={onCancel}>
      <div
        className="alert-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-label={t('confirm.title')}
        aria-describedby="confirm-message"
        onClick={(event) => event.stopPropagation()}
      >
        <p id="confirm-message" className="alert-message">
          {message}
        </p>
        <div className="alert-actions">
          <button type="button" className="alert-secondary" onClick={onCancel}>
            {cancelLabel ?? t('common.cancel')}
          </button>
          <button type="button" autoFocus onClick={onConfirm}>
            {confirmLabel ?? t('common.confirm')}
          </button>
        </div>
      </div>
    </div>
  );
}
