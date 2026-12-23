import { useEffect, useState } from 'react';
import { NodeSelect } from '../calc/NodeSelect';
import { EXAMPLES } from '../examples';
import { useI18n } from '../i18n';

interface CreateProjectDialogProps {
  initialTemplate?: string;
  initialName?: string;
  onCreate: (input: { id?: string; name: string; template?: string }) => Promise<void>;
  onClose: () => void;
}

const BLANK_TEMPLATE = '__blank__';

// Creates a backend-managed isolated project (blank or initialized from an example template).
export function CreateProjectDialog({
  initialTemplate,
  initialName,
  onCreate,
  onClose,
}: CreateProjectDialogProps) {
  const { t } = useI18n();
  const [name, setName] = useState(initialName ?? '');
  const [id, setId] = useState('');
  const [template, setTemplate] = useState(initialTemplate || BLANK_TEMPLATE);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const templateOptions = [
    { value: BLANK_TEMPLATE, label: t('project.templateBlank') },
    ...EXAMPLES.map((ex) => ({ value: ex.folder, label: `${ex.label} (${ex.folder})` })),
  ];

  const submit = async () => {
    const trimmedName = name.trim();
    if (!trimmedName || busy) return;
    setBusy(true);
    setError(null);
    try {
      const trimmedId = id.trim();
      await onCreate({
        ...(trimmedId ? { id: trimmedId } : {}),
        name: trimmedName,
        ...(template !== BLANK_TEMPLATE ? { template } : {}),
      });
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
        aria-label={t('project.createTitle')}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="dialog-header">
          <strong>{t('project.createTitle')}</strong>
          <button type="button" className="dialog-close" onClick={onClose} aria-label={t('common.close')}>
            ×
          </button>
        </div>
        <div className="project-body">
          <label className="dialog-field">
            <span>{t('project.nameLabel')}</span>
            <input
              className="project-path"
              value={name}
              autoFocus
              spellCheck={false}
              placeholder={t('project.namePlaceholder')}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void submit();
              }}
            />
          </label>
          <label className="dialog-field">
            <span>{t('project.idLabel')}</span>
            <input
              className="project-path"
              value={id}
              spellCheck={false}
              placeholder={t('project.idPlaceholder')}
              onChange={(event) => setId(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void submit();
              }}
            />
          </label>
          <div className="dialog-field">
            <span>{t('project.templateLabel')}</span>
            <NodeSelect
              label={t('project.templateLabel')}
              value={template}
              options={templateOptions}
              onChange={setTemplate}
            />
          </div>
          <div className="project-actions">
            <button type="button" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button type="button" onClick={() => void submit()} disabled={!name.trim() || busy}>
              {busy ? t('project.creating') : t('project.create')}
            </button>
          </div>
          {error && (
            <p className="project-error" role="alert">
              {error}
            </p>
          )}
          <p className="project-hint">{t('project.createHint')}</p>
        </div>
      </div>
    </div>
  );
}

interface RenameProjectDialogProps {
  currentName: string;
  onRename: (name: string) => Promise<void>;
  onClose: () => void;
}

export function RenameProjectDialog({ currentName, onRename, onClose }: RenameProjectDialogProps) {
  const { t } = useI18n();
  const [name, setName] = useState(currentName);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const submit = async () => {
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onRename(trimmed);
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
        aria-label={t('project.renameTitle')}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="dialog-header">
          <strong>{t('project.renameTitle')}</strong>
          <button type="button" className="dialog-close" onClick={onClose} aria-label={t('common.close')}>
            ×
          </button>
        </div>
        <div className="project-body">
          <label className="dialog-field">
            <span>{t('project.nameLabel')}</span>
            <input
              className="project-path"
              value={name}
              autoFocus
              spellCheck={false}
              placeholder={t('project.namePlaceholder')}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void submit();
              }}
            />
          </label>
          <div className="project-actions">
            <button type="button" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button type="button" onClick={() => void submit()} disabled={!name.trim() || busy}>
              {busy ? t('project.renaming') : t('project.renameSave')}
            </button>
          </div>
          {error && (
            <p className="project-error" role="alert">
              {error}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
