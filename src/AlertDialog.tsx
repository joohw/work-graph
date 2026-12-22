import { useEffect } from 'react';

// Message box in place of the browser's alert. It closes with its button, Enter or Escape.
export function AlertDialog({ message, onClose }: { message: string; onClose: () => void }) {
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
        aria-label="提示"
        aria-describedby="alert-message"
      >
        <p id="alert-message" className="alert-message">
          {message}
        </p>
        <div className="alert-actions">
          <button type="button" autoFocus onClick={onClose}>
            确定
          </button>
        </div>
      </div>
    </div>
  );
}

// Confirmation box for destructive actions such as clearing cached run results. Escape or clicking the backdrop cancels.
export function ConfirmDialog({
  message,
  confirmLabel = '确定',
  cancelLabel = '取消',
  onConfirm,
  onCancel,
}: {
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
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
        aria-label="确认操作"
        aria-describedby="confirm-message"
        onClick={(event) => event.stopPropagation()}
      >
        <p id="confirm-message" className="alert-message">
          {message}
        </p>
        <div className="alert-actions">
          <button type="button" className="alert-secondary" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button type="button" autoFocus onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
