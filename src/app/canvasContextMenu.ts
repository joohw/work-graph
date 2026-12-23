import type { Node } from '@xyflow/react';
import type { KindSpec } from '../../engine/registry';
import type { MenuItem } from '../ContextMenu';
import { BOUNDARY_IN, BOUNDARY_OUT, CLUSTER } from '../graph/boundary';
import { localizedKindLabel } from '../i18n/kinds';
import type { Locale, MessageKey } from '../i18n';
import { addableOf, hasCode } from './editorUtils';

interface BuildCanvasMenuOptions {
  clicked: Node | undefined;
  selected: Node[];
  totalNodes: number;
  position: { x: number; y: number };
  topologyReadOnly: boolean;
  effectiveReadOnly: boolean;
  kinds: readonly KindSpec[];
  locale: Locale;
  canUndo: boolean;
  canRedo: boolean;
  hasClipboard: boolean;
  t: (key: MessageKey) => string;
  onEditCode: (id: string) => void;
  onEditNote: (id: string) => void;
  onAddNode: (type: string, position: { x: number; y: number }) => void;
  onCluster: () => void;
  onUncluster: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onCut: (nodes: Node[]) => void;
  onCopy: (nodes: Node[]) => void;
  onPaste: () => void;
  onSelectAll: () => void;
}

export function buildCanvasMenuItems({
  clicked,
  selected,
  totalNodes,
  position,
  topologyReadOnly,
  effectiveReadOnly,
  kinds,
  locale,
  canUndo,
  canRedo,
  hasClipboard,
  t,
  onEditCode,
  onEditNote,
  onAddNode,
  onCluster,
  onUncluster,
  onUndo,
  onRedo,
  onCut,
  onCopy,
  onPaste,
  onSelectAll,
}: BuildCanvasMenuOptions): MenuItem[] {
  const canGroup =
    selected.length >= 2 &&
    selected.every((n) => n.type !== CLUSTER && n.type !== BOUNDARY_IN && n.type !== BOUNDARY_OUT);
  const canUngroup = selected.some((n) => n.type === CLUSTER);
  const items: MenuItem[] = [];

  if (!topologyReadOnly && clicked && hasCode(clicked.data)) {
    const execId = clicked.id;
    items.push({ label: t('menu.editCode'), onSelect: () => onEditCode(execId) });
  }
  if (!effectiveReadOnly && clicked) {
    const targetId = clicked.id;
    const rawNote = (clicked.data as { note?: unknown }).note;
    const hasNote = typeof rawNote === 'string' && rawNote.trim() !== '';
    items.push({ label: hasNote ? t('menu.editNote') : t('menu.addNote'), onSelect: () => onEditNote(targetId) });
  }

  if (!topologyReadOnly) {
    items.push({
      label: t('menu.addNode'),
      onSelect: () => {},
      children: addableOf(kinds).map((k) => ({
        label: localizedKindLabel(k, locale),
        onSelect: () => onAddNode(k.type, position),
      })),
    });
    items.push(
      { label: t('menu.group'), hint: 'Ctrl+G', disabled: !canGroup, onSelect: onCluster },
      { label: t('menu.ungroup'), hint: 'Ctrl+Shift+G', disabled: !canUngroup, onSelect: onUncluster },
    );
    items.push(
      { label: t('menu.undo'), hint: 'Ctrl+Z', disabled: !canUndo, onSelect: onUndo },
      { label: t('menu.redo'), hint: 'Ctrl+Y', disabled: !canRedo, onSelect: onRedo },
    );
    items.push(
      { label: t('menu.cut'), hint: 'Ctrl+X', disabled: selected.length === 0, onSelect: () => onCut(selected) },
      { label: t('menu.copy'), hint: 'Ctrl+C', disabled: selected.length === 0, onSelect: () => onCopy(selected) },
      { label: t('menu.paste'), hint: 'Ctrl+V', disabled: !hasClipboard, onSelect: onPaste },
      { label: t('menu.selectAll'), hint: 'Ctrl+A', disabled: totalNodes === 0, onSelect: onSelectAll },
    );
  } else {
    items.push(
      { label: t('menu.copy'), hint: 'Ctrl+C', disabled: selected.length === 0, onSelect: () => onCopy(selected) },
      { label: t('menu.selectAll'), hint: 'Ctrl+A', disabled: totalNodes === 0, onSelect: onSelectAll },
    );
  }

  return items;
}
