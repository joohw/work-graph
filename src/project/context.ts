import { createContext } from 'react';
import type { GraphInterface } from './api';

// What a node renderer needs to know about the project: the graph list, their interfaces,
// and how to open one.
export interface ProjectView {
  graphs: string[];
  active: string | null;
  interfaces: GraphInterface[];
  openGraph: (path: string) => void;
}

export const ProjectContext = createContext<ProjectView>({
  graphs: [],
  active: null,
  interfaces: [],
  openGraph: () => {},
});
