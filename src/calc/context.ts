import { createContext } from 'react';
import type { CalcValue } from './calc';

export interface CalcContextValue {
  // Evaluated output of every node, keyed by node id.
  values: Record<string, CalcValue>;
  // Patch a node's data (for example, when the user edits a number).
  updateNode: (id: string, patch: Record<string, unknown>) => void;
}

export const CalcContext = createContext<CalcContextValue>({
  values: {},
  updateNode: () => {},
});
