import { useEffect } from 'react';
import type { CalcValue } from './calc';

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
        aria-label="编辑代码"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="dialog-header">
          <strong>编辑代码</strong>
          <span className="muted">inputs 为连入的值，return 为输出</span>
          <button type="button" className="dialog-close" onClick={onClose} aria-label="关闭">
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
            <span className="muted">上次运行输出</span>
            <output>{output === undefined ? '—' : String(output)}</output>
          </div>
        </div>
      </div>
    </div>
  );
}
