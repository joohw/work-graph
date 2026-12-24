import type { FitViewOptions } from '@xyflow/react';
import type { KindSpec } from '../../engine/registry';
import type { PersistentRun } from '../calc/api';
import type { GraphDocument } from '../graph/store';
import { CLUSTER } from '../graph/boundary';
import { MAIN_GRAPH } from '../project/useProject';
import type { MenuItem } from '../ContextMenu';

// Play runs the graph from its own sources; test feeds its test inputs to its 入口 nodes.
export type RunMode = 'play' | 'test';

export const NO_IDS: ReadonlySet<string> = new Set<string>();

// Wires run at 0°, 45° and 90°, and may cross other nodes.
export const WIRE_SHAPE = { type: 'routed' } as const;

export interface MenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

export interface PointerLike {
  preventDefault: () => void;
  clientX: number;
  clientY: number;
}

// Which step a stepping run advances: one top-level node, or one layer.
export type StepUnit = 'node' | 'layer';

// Active persistent run while it can still be paused/resumed.
export type ActiveRunState = { id: string; status: 'running' | 'paused' };

// The data a new node starts with: its kind's default data.
export function defaultDataOf(kinds: readonly KindSpec[], type: string): Record<string, unknown> {
  return structuredClone(
    kinds.find((k) => k.type === type)?.defaultData ?? {},
  ) as Record<string, unknown>;
}

// The kinds the right-click menu adds to the canvas: every kind of the project except a cluster, which comes from grouping.
export function addableOf(kinds: readonly KindSpec[]): KindSpec[] {
  return kinds.filter((k) => k.type !== CLUSTER);
}

// A node with a `code` field is edited in the code dialog, opened from the context menu.
export function hasCode(data: Record<string, unknown>): boolean {
  return typeof data.code === 'string';
}

// Typing in a field keeps its own copy and paste.
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

// Two documents hold the same nodes and wires, object for object. An edit that changes nothing is not recorded.
export function sameLevel(a: GraphDocument, b: GraphDocument): boolean {
  return (
    a.nodes.length === b.nodes.length &&
    a.edges.length === b.edges.length &&
    a.nodes.every((n, i) => n === b.nodes[i]) &&
    a.edges.every((e, i) => e === b.edges[i])
  );
}

export function folderName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

export function runMatchesGraph(run: PersistentRun, graphPath: string | null): boolean {
  if (!graphPath) return true;
  return run.graphPath ? run.graphPath === graphPath : graphPath === MAIN_GRAPH;
}

export function formatRunTime(ts?: number): string {
  if (!ts) return '';
  return new Date(ts).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatRunDuration(run: PersistentRun): string | null {
  if (run.startedAt === undefined || run.endedAt === undefined) return null;
  const ms = Math.max(0, run.endedAt - run.startedAt);
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

// Reserves top clearance for the floating toolbars/banners (and cluster breadcrumb trail when nested).
export function fitViewOptionsFor(inCluster: boolean): FitViewOptions {
  return {
    padding: {
      top: inCluster ? '96px' : '72px',
      right: '32px',
      bottom: '32px',
      left: '32px',
    },
  };
}
