import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';

interface McpDialogProps {
  projectId: string | null;
  projectName: string | null;
  onClose: () => void;
}

function fallbackCopyText(text: string): boolean {
  if (typeof document === 'undefined' || !document.body) return false;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  textarea.style.top = '0';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  textarea.focus();
  textarea.select();
  textarea.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    document.body.removeChild(textarea);
    previousFocus?.focus();
  }
  return ok;
}

async function copyText(text: string): Promise<boolean> {
  const canUseClipboardApi =
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    typeof navigator !== 'undefined' &&
    typeof navigator.clipboard?.writeText === 'function';
  if (canUseClipboardApi) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to synchronous execCommand fallback.
    }
  }
  return fallbackCopyText(text);
}

export function McpDialog({ projectId, projectName, onClose }: McpDialogProps) {
  const { t } = useI18n();
  const [copiedKey, setCopiedKey] = useState<'project' | 'global' | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, [onClose]);

  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'http://127.0.0.1:55555';
  const globalUrl = `${origin}/mcp`;
  const projectUrl = projectId ? `${origin}/api/projects/${encodeURIComponent(projectId)}/mcp` : null;

  const copy = async (kind: 'project' | 'global', text: string) => {
    const ok = await copyText(text);
    if (!ok) return;
    setCopiedKey(kind);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setCopiedKey((cur) => (cur === kind ? null : cur));
    }, 1800);
  };

  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <div
        className="dialog mcp-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t('mcp.title')}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="dialog-header">
          <strong>{t('mcp.title')}</strong>
          {projectName && <span className="muted">{projectName}</span>}
          <button type="button" className="dialog-close" onClick={onClose} aria-label={t('common.close')}>
            ×
          </button>
        </header>

        <div className="mcp-dialog-body">
          {projectUrl && (
            <div className="mcp-block">
              <div className="mcp-block-head">
                <span className="mcp-block-label">{t('mcp.projectEndpoint')}</span>
                <span className="mcp-block-hint">{t('mcp.projectEndpointHint')}</span>
              </div>
              <div className="mcp-copy-row">
                <code className="mcp-url">{projectUrl}</code>
                <button
                  type="button"
                  className="secrets-row-btn"
                  onClick={() => void copy('project', projectUrl)}
                >
                  {copiedKey === 'project' ? t('mcp.copied') : t('mcp.copy')}
                </button>
              </div>
            </div>
          )}

          <div className="mcp-block">
            <div className="mcp-block-head">
              <span className="mcp-block-label">{t('mcp.globalEndpoint')}</span>
              <span className="mcp-block-hint">{t('mcp.globalEndpointHint')}</span>
            </div>
            <div className="mcp-copy-row">
              <code className="mcp-url">{globalUrl}</code>
              <button
                type="button"
                className="secrets-row-btn"
                onClick={() => void copy('global', globalUrl)}
              >
                {copiedKey === 'global' ? t('mcp.copied') : t('mcp.copy')}
              </button>
            </div>
          </div>

          <p className="mcp-tools-note">{t('mcp.toolsSummary')}</p>
        </div>
      </div>
    </div>
  );
}
