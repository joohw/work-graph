import { createContext } from 'react';
import type { KindSpec } from '../../engine/registry';
import type { CalcValue } from './calc';

export interface CalcContextValue {
  // Path of the currently open project folder, when any.
  projectPath?: string | null;
  // The node kinds of the open project: the system kinds and its use case's kinds.
  kinds: readonly KindSpec[];
  // Built-in example projects are read-only: node controls must not change their data.
  readOnly: boolean;
  // Evaluated output of every node, keyed by node id.
  values: Record<string, CalcValue>;
  // Error message of each node that failed in the last run.
  errors: Record<string, string>;
  // Real time each node spent computing in the run that produced its result, in milliseconds.
  durations: Record<string, number>;
  // Opens the built-in note editor for the given node id.
  editNote: (id: string) => void;
  // Opens the preview of the given node in its large dialog.
  openPreview: (id: string) => void;
  // Ids of the delay nodes that are counting down their wait right now.
  running: ReadonlySet<string>;
  // Patch a node's data (for example, when the user edits a number).
  updateNode: (id: string, patch: Record<string, unknown>) => void;
  // User-dragged minimum height per node id (px). Layout-owned and independent from node.data.
  heightOverrides: Record<string, number>;
  // Sets or clears a node's height override. Consecutive frames with dragging=true merge into one undo step.
  setNodeHeight: (id: string, height: number | undefined, dragging: boolean) => void;
  // 入口 nodes of the open graph that a test input can be bound to.
  entries: { id: string; label: string }[];
  // Tests the open graph: its test inputs feed its 入口 nodes, and the results show on its 出口 nodes.
  runTest: () => void;
  // False while a run is in progress.
  canRun: boolean;
}

export const CalcContext = createContext<CalcContextValue>({
  kinds: [],
  readOnly: false,
  values: {},
  errors: {},
  durations: {},
  editNote: () => {},
  openPreview: () => {},
  running: new Set<string>(),
  updateNode: () => {},
  heightOverrides: {},
  setNodeHeight: () => {},
  entries: [],
  runTest: () => {},
  canRun: false,
});
