import { useContext, useEffect, useRef, useState, type ComponentType } from 'react';
import * as Tooltip from '@radix-ui/react-tooltip';
import { Handle, Position, type NodeProps } from '@xyflow/react';
import { NOTE_HANDLE } from './calc/calc';
import { CalcContext } from './calc/context';

export const NOTE = 'note';

// Equips a non-note node with the hidden target anchor that dashed note wires land on and the top-right circular note badge.
export function withNoteSlot(Component: ComponentType<NodeProps>): ComponentType<NodeProps> {
  function AnnotatedNode(props: NodeProps) {
    return (
      <>
        <Handle
          id={NOTE_HANDLE}
          type="target"
          position={Position.Left}
          isConnectableStart={false}
          className="note-target-handle"
        />
        <Component {...props} />
        <NoteBadge id={props.id} />
      </>
    );
  }
  AnnotatedNode.displayName = `Annotated(${Component.displayName || Component.name || 'Node'})`;
  return AnnotatedNode;
}

// 注释: free text on the canvas. Its right handle connects dashed annotation wires to other nodes, taking no part in calculation.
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
        <Handle id={NOTE_HANDLE} type="source" position={Position.Right} />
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
      <Handle id={NOTE_HANDLE} type="source" position={Position.Right} />
    </div>
  );
}

// Top-right circular indicator on any node that has one or more notes connected to it; hovering shows the note texts.
export function NoteBadge({ id }: { id: string }) {
  const { notes } = useContext(CalcContext);
  const items = notes[id];
  if (!items || items.length === 0) return null;
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button type="button" className="nodrag nokey note-badge" aria-label="查看注释">
          <svg width="10" height="10" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <circle cx="6" cy="3.25" r="1" fill="currentColor" />
            <path d="M6 5.5v3.75" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="note-tooltip" side="top" align="end" sideOffset={6} collisionPadding={8}>
          {items.map((text, index) => (
            <div key={index} className="note-tooltip-item">
              {text.trim() ? text : <span className="note-empty">（空注释）</span>}
            </div>
          ))}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
