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
