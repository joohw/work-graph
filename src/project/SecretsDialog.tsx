import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';

interface SecretsDialogProps {
  scope: 'project' | 'global';
  scopeLabel?: string;
  keys: string[];
  onSave: (key: string, value: string) => Promise<void>;
  onDelete: (key: string) => Promise<void>;
  onClose: () => void;
}

export function SecretsDialog({ scope, scopeLabel, keys, onSave, onDelete, onClose }: SecretsDialogProps) {
  const { t } = useI18n();
  const title = scope === 'global' ? t('secrets.globalTitle') : t('secrets.title');
  const hint = scope === 'global' ? t('secrets.globalHint') : t('secrets.projectHint');
  const emptyText = scope === 'global' ? t('secrets.globalEmpty') : t('secrets.empty');
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  const [revealed, setRevealed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const keyRef = useRef<HTMLInputElement>(null);
  const valueRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    keyRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const submit = async () => {
    const trimmedKey = key.trim();
    if (!trimmedKey || !value || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSave(trimmedKey, value);
      setKey('');
      setValue('');
      setRevealed(false);
      keyRef.current?.focus();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (targetKey: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onDelete(targetKey);
      if (key.trim() === targetKey) {
        setKey('');
        setValue('');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const pickForUpdate = (targetKey: string) => {
    setKey(targetKey);
    setValue('');
    setError(null);
    requestAnimationFrame(() => valueRef.current?.focus());
  };

  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div
        className="dialog secrets-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="dialog-header">
          <strong>{title}</strong>
          {scopeLabel && <span className="muted">{scopeLabel}</span>}
          <button type="button" className="dialog-close" onClick={onClose} aria-label={t('common.close')}>
            ×
          </button>
        </header>

        <div className="secrets-dialog-body">
          <p className="project-hint">{hint}</p>
          <div className="secrets-table" role="list">
            {keys.length === 0 ? (
              <p className="secrets-empty">{emptyText}</p>
            ) : (
              keys.map((item) => {
                const editing = key.trim() === item;
                return (
                  <div key={item} className={`secrets-row${editing ? ' active' : ''}`} role="listitem">
                    <code className="secrets-key">{item}</code>
                    <span className="secrets-mask" aria-label={t('secrets.configured')}>
                      ••••••••
                    </span>
                    <div className="secrets-row-actions">
                      <button
                        type="button"
                        className="secrets-row-btn"
                        disabled={busy}
                        onClick={() => pickForUpdate(item)}
                      >
                        {t('secrets.edit')}
                      </button>
                      <button
                        type="button"
                        className="secrets-row-btn danger"
                        disabled={busy}
                        onClick={() => void remove(item)}
                      >
                        {t('secrets.delete')}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="secrets-entry">
            <input
              ref={keyRef}
              className="secrets-input secrets-input-key"
              value={key}
              spellCheck={false}
              aria-label={t('secrets.keyLabel')}
              placeholder={t('secrets.keyPlaceholder')}
              onChange={(event) => setKey(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') valueRef.current?.focus();
              }}
            />
            <div className="secrets-value-wrap">
              <input
                ref={valueRef}
                className="secrets-input secrets-input-value"
                type={revealed ? 'text' : 'password'}
                value={value}
                autoComplete="new-password"
                aria-label={t('secrets.valueLabel')}
                placeholder={t('secrets.valuePlaceholder')}
                onChange={(event) => setValue(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void submit();
                }}
              />
              <button
                type="button"
                className="secrets-eye-btn"
                onClick={() => setRevealed((v) => !v)}
                aria-label={revealed ? t('secrets.hide') : t('secrets.show')}
                title={revealed ? t('secrets.hide') : t('secrets.show')}
              >
                {revealed ? (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                    <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                    <line x1="1" y1="1" x2="23" y2="23" />
                  </svg>
                ) : (
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                )}
              </button>
            </div>
            <button
              type="button"
              className="secrets-save-btn"
              onClick={() => void submit()}
              disabled={!key.trim() || !value || busy}
            >
              {busy ? t('secrets.saving') : t('secrets.addOrUpdate')}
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
