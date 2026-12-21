import { useContext, useEffect, useRef, useState } from 'react';
import type { NodeProps } from '@xyflow/react';
import { CalcContext } from './calc/context';

export const NOTE = 'note';

// 注释: free text on the canvas. It has no handles and takes no part in calculation.
// Double-click to edit; leaving the field or pressing Ctrl+Enter saves the text.
export function NoteNode({ id, data }: NodeProps) {
  const { updateNode } = useContext(CalcContext);
  const text = (data as { text?: string }).text ?? '';
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(text);
  const field = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (editing) field.current?.focus();
  }, [editing]);

  const finish = () => {
    setEditing(false);
    if (draft !== text) updateNode(id, { text: draft });
  };

  if (editing) {
    return (
      <div className="note-node editing">
        <textarea
          ref={field}
          className="nodrag note-input"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={finish}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) finish();
          }}
        />
      </div>
    );
  }

  return (
    <div
      className="note-node"
      onDoubleClick={() => {
        setDraft(text);
        setEditing(true);
      }}
    >
      {text || <span className="note-empty">双击编辑</span>}
    </div>
  );
}
