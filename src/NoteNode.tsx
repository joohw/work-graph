import { useContext, useEffect, useRef, useState, type ComponentType } from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';
import type { NodeProps } from '@xyflow/react';
import { CalcContext } from './calc/context';
import { useI18n } from './i18n';

// Equips a node with the top-right note badge driven by its built-in `data.note` property.
export function withNoteSlot(Component: ComponentType<NodeProps>): ComponentType<NodeProps> {
  function AnnotatedNode(props: NodeProps) {
    const rawNote = (props.data as { note?: unknown } | undefined)?.note;
    const note = typeof rawNote === 'string' ? rawNote : '';
    return (
      <>
        <Component {...props} />
        <NoteBadge id={props.id} note={note} />
      </>
    );
  }
  AnnotatedNode.displayName = `Annotated(${Component.displayName || Component.name || 'Node'})`;
  return AnnotatedNode;
}

// Top-right circular indicator on any node that has a built-in `data.note`; hovering shows the note, clicking edits it.
export function NoteBadge({ id, note }: { id: string; note: string }) {
  const { editNote, readOnly } = useContext(CalcContext);
  const { t } = useI18n();
  if (!note.trim()) return null;
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          className="nodrag nokey note-badge"
          disabled={readOnly}
          aria-label={t('note.viewOrEdit')}
          onClick={(e) => {
            e.stopPropagation();
            editNote(id);
          }}
        >
          <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <circle cx="6" cy="3.25" r="1" fill="currentColor" />
            <path d="M6 5.5v3.75" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="note-tooltip" side="top" align="end" sideOffset={6} collisionPadding={8}>
          <div className="note-tooltip-item">{note}</div>
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

// Dialog for editing a node's built-in `data.note` property.
export function NoteDialog({
  title,
  note,
  onSave,
  onClose,
}: {
  title: string;
  note: string;
  onSave: (next: string | undefined) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(note);
  const field = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    field.current?.focus();
  }, []);

  const commit = () => {
    const trimmed = draft.trim();
    onSave(trimmed ? draft : undefined);
    onClose();
  };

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
        className="dialog dialog-note"
        role="dialog"
        aria-modal="true"
        aria-label={t('note.edit')}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="dialog-header">
          <strong>{t('note.editTitle', { title })}</strong>
          <span className="muted">{t('note.shortcut')}</span>
          <button type="button" className="dialog-close" onClick={onClose} aria-label={t('common.close')}>
            ×
          </button>
        </header>
        <div className="note-dialog-body">
          <textarea
            ref={field}
            className="note-dialog-editor"
            placeholder={t('note.placeholder')}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                commit();
              }
            }}
          />
          <div className="note-dialog-actions">
            {note.trim() !== '' && (
              <button
                type="button"
                className="alert-secondary"
                onClick={() => {
                  onSave(undefined);
                  onClose();
                }}
              >
                {t('note.clear')}
              </button>
            )}
            <button type="button" className="alert-secondary" onClick={onClose}>
              {t('common.cancel')}
            </button>
            <button type="button" onClick={commit}>
              {t('common.save')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
