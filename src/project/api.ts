import type { GraphRecord } from '../../engine/types';
import type { GraphDocument } from '../graph/store';
import type { LayoutDocument } from '../graph/layoutFile';

// Project folder state as owned by the local backend: a folder with many graph files.
export interface ProjectState {
  path: string | null;
  // The use case the folder is (one of the shipped examples), or null: it decides the node kinds the project has.
  usecase: string | null;
  graphs: string[];
}

export interface GraphFile {
  path: string;
  document: unknown;
  // The graph's layout file, or null when it has none yet.
  layout: unknown;
}

export interface GraphPort {
  id: string;
  label: string;
}

// Inputs and outputs of one graph, derived from its 入口/出口 nodes.
export interface GraphInterface {
  path: string;
  inputs: GraphPort[];
  outputs: GraphPort[];
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message =
      typeof body === 'object' && body !== null && 'error' in body
        ? String((body as { error: unknown }).error)
        : `HTTP ${response.status}`;
    throw new Error(message);
  }
  return body as T;
}

function postJson(url: string, payload: unknown): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  };
}

export const getProject = () => request<ProjectState>('/api/project');

export const examplePath = (name: string) =>
  request<{ path: string }>(`/api/example?name=${encodeURIComponent(name)}`);

export const openProject = (path: string) =>
  request<ProjectState>('/api/project/open', postJson('/api/project/open', { path }));

export const closeProject = () => request<ProjectState>('/api/project/close', { method: 'POST' });

export const pickFolder = () => request<{ path: string | null }>('/api/project/pick', { method: 'POST' });

export const readGraph = (path: string) =>
  request<GraphFile>(`/api/project/graph?path=${encodeURIComponent(path)}`);

// `project` is the folder the graph belongs to. The backend writes only while that folder is still the open one.
export const saveGraph = (project: string, path: string, document: GraphDocument, layout?: LayoutDocument) =>
  request<{ saved: boolean }>('/api/project/graph', postJson('/api/project/graph', { project, path, document, layout }));

export const deleteGraph = (path: string) =>
  request<{ deleted: boolean }>(`/api/project/graph?path=${encodeURIComponent(path)}`, {
    method: 'DELETE',
  });

export const getInterfaces = () => request<{ graphs: GraphInterface[] }>('/api/project/interfaces');

export const getProjectGraphs = () => request<{ graphs: Record<string, GraphRecord> }>('/api/project/graphs');
