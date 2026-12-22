import { useState } from 'react';

interface ProjectDialogProps {
  initialPath: string | null;
  onBrowse: () => Promise<string | null>;
  onOpen: (path: string) => Promise<void>;
  onClose: () => void;
}

// Opens a project folder: type a path or use the backend's native folder picker.
export function ProjectDialog({ initialPath, onBrowse, onOpen, onClose }: ProjectDialogProps) {
  const [path, setPath] = useState(initialPath ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const browse = async () => {
    setError(null);
    try {
      const picked = await onBrowse();
      if (picked) setPath(picked);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const open = async () => {
    const target = path.trim();
    if (!target || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onOpen(target);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <div
        className="dialog project-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="打开项目文件夹"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="dialog-header">
          <strong>打开项目文件夹</strong>
          <button type="button" className="dialog-close" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>
        <div className="project-body">
          <input
            className="project-path"
            value={path}
            autoFocus
            spellCheck={false}
            placeholder="例如 D:\work-graph"
            onChange={(event) => setPath(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void open();
            }}
          />
          <div className="project-actions">
            <button type="button" onClick={() => void browse()}>
              浏览…
            </button>
            <button type="button" onClick={() => void open()} disabled={!path.trim() || busy}>
              {busy ? '打开中…' : '打开'}
            </button>
          </div>
          {error && (
            <p className="project-error" role="alert">
              {error}
            </p>
          )}
          <p className="project-hint">
            打开后，图会自动保存到当前图文件（*.wg.json），读取节点会相对该文件夹查找 JSON 文件。
          </p>
        </div>
      </div>
    </div>
  );
}
