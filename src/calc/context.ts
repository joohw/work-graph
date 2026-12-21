import { createContext } from 'react';
import type { CalcValue } from './calc';

export interface CalcContextValue {
  // Evaluated output of every node, keyed by node id.
  values: Record<string, CalcValue>;
  // Error message of each node that failed in the last run.
  errors: Record<string, string>;
  // Ids of the delay nodes that are counting down their wait right now.
  running: ReadonlySet<string>;
  // Patch a node's data (for example, when the user edits a number).
  updateNode: (id: string, patch: Record<string, unknown>) => void;
}

export const CalcContext = createContext<CalcContextValue>({
  values: {},
  errors: {},
  running: new Set<string>(),
  updateNode: () => {},
});
