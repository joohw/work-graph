import type { Node } from '@xyflow/react';

const PADDING = 24;
const HEADER = 32;
const FALLBACK = { width: 150, height: 40 };

function sizeOf(node: Node) {
  return {
    width: node.measured?.width ?? node.width ?? FALLBACK.width,
    height: node.measured?.height ?? node.height ?? FALLBACK.height,
  };
}

// Wrap the selected top-level nodes in a new group node.
// The group is placed before its children, as React Flow requires.
export function groupNodes(nodes: Node[], ids: string[], groupId: string, label: string): Node[] {
  const members = nodes.filter((n) => ids.includes(n.id) && !n.parentId && n.type !== 'group');
  if (members.length < 2) return nodes;

  const minX = Math.min(...members.map((n) => n.position.x));
  const minY = Math.min(...members.map((n) => n.position.y));
  const maxX = Math.max(...members.map((n) => n.position.x + sizeOf(n).width));
  const maxY = Math.max(...members.map((n) => n.position.y + sizeOf(n).height));

  const origin = { x: minX - PADDING, y: minY - PADDING - HEADER };
  const group: Node = {
    id: groupId,
    type: 'group',
    position: origin,
    style: {
      width: maxX - minX + PADDING * 2,
      height: maxY - minY + PADDING * 2 + HEADER,
    },
    data: { label },
    selected: true,
  };

  const memberIds = new Set(members.map((n) => n.id));
  const children = nodes.map((n): Node => {
    if (!memberIds.has(n.id)) return { ...n, selected: false };
    return {
      ...n,
      parentId: groupId,
      extent: 'parent',
      position: { x: n.position.x - origin.x, y: n.position.y - origin.y },
      selected: false,
    };
  });

  return [group, ...children];
}

// Remove a group node and move its children back to top-level, at absolute positions.
export function ungroupNodes(nodes: Node[], groupId: string): Node[] {
  const group = nodes.find((n) => n.id === groupId);
  if (!group) return nodes;

  return nodes
    .filter((n) => n.id !== groupId)
    .map((n) => {
      if (n.parentId !== groupId) return n;
      const { parentId: _parentId, extent: _extent, ...rest } = n;
      return {
        ...rest,
        position: { x: n.position.x + group.position.x, y: n.position.y + group.position.y },
      };
    });
}
