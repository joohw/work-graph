import type { KindSpec } from '../../engine/registry';
import type { PersistentRun } from '../calc/api';
import type { GraphRecord } from '../../engine/types';
import type { GraphDocument } from '../graph/store';
import type { LayoutDocument } from '../graph/layoutFile';
import { getClientId, getClientLabel } from './client';

// Backend-managed project metadata.
export interface ProjectMeta {
  id: string;
  name: string;
  template?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectState {
  path: string | null;
  // The use case the project belongs to (for template/example kinds), or null.
  usecase: string | null;
  graphs: string[];
  // Built-in examples are read-only in the app; managed projects are always writable.
  readOnly: boolean;
}

export interface ManagedProjectDetail {
  project: ProjectMeta;
  state: ProjectState;
}

export interface LeaseHolder {
  clientId: string;
  label: string;
  acquiredAt: number;
  expiresAt: number;
}

export interface LeaseSnapshot {
  holder: LeaseHolder | null;
}

export type LeaseSseEvent = {
  type: 'lease.snapshot' | 'lease.changed';
  snapshot?: LeaseSnapshot;
  lease?: LeaseSnapshot;
};

export type ProjectTarget =
  | { kind: 'managed'; id: string }
  | { kind: 'path'; path: string };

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

export interface ProjectKindInfo {
  type: string;
  dir: string;
  version: number | string;
  hash: string;
  hasCompute: boolean;
  hasView: boolean;
  hasTests: boolean;
  viewUrl?: string;
  timeoutMs: number;
  compileError?: { dir: string; type?: string; code: string; message: string; line?: number };
}

export interface KindsResponse {
  kinds: KindSpec[];
  projectKinds: ProjectKindInfo[];
  errors: Array<{ dir: string; type?: string; code: string; message: string; line?: number }>;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!headers.has('x-wg-client-id')) {
    headers.set('x-wg-client-id', getClientId());
  }
  const response = await fetch(url, { ...init, headers });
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

function jsonInit(method: 'POST' | 'PUT' | 'PATCH', payload: unknown): RequestInit {
  return {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  };
}

function normalizeTarget(project?: ProjectTarget | string | null): ProjectTarget | null {
  if (!project) return null;
  if (typeof project === 'string') return { kind: 'path', path: project };
  return project;
}

function withProjectQuery(url: string, path?: string | null): string {
  if (!path) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}project=${encodeURIComponent(path)}`;
}

function projectEndpoint(
  target: ProjectTarget | null,
  managedSubPath: string,
  legacyPath: string,
): string {
  if (target?.kind === 'managed') {
    return `/api/projects/${encodeURIComponent(target.id)}${managedSubPath}`;
  }
  return withProjectQuery(legacyPath, target?.path);
}

// --- Managed project lifecycle ---

export const listProjects = () => request<{ projects: ProjectMeta[]; recent: ProjectMeta[] }>('/api/projects');

export const createProject = (input: { id?: string; name: string; template?: string }) =>
  request<{ project: ProjectMeta }>('/api/projects', jsonInit('POST', input));

export const getManagedProject = (id: string) =>
  request<ManagedProjectDetail>(`/api/projects/${encodeURIComponent(id)}`);

export const updateManagedProject = (id: string, patch: { name?: string }) =>
  request<{ project: ProjectMeta }>(`/api/projects/${encodeURIComponent(id)}`, jsonInit('PATCH', patch));

export const deleteManagedProject = (id: string) =>
  request<{ deleted: boolean; id: string }>(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' });

// --- Single-writer project lease ---

export const getLease = (projectId: string) =>
  request<{ lease: LeaseSnapshot }>(`/api/projects/${encodeURIComponent(projectId)}/lease`);

export const acquireLease = (projectId: string) =>
  request<{ granted: boolean; lease: LeaseSnapshot }>(
    `/api/projects/${encodeURIComponent(projectId)}/lease/acquire`,
    jsonInit('POST', { clientId: getClientId(), label: getClientLabel() }),
  );

export const heartbeatLease = (projectId: string) =>
  request<{ ok: boolean; lease: LeaseSnapshot }>(
    `/api/projects/${encodeURIComponent(projectId)}/lease/heartbeat`,
    jsonInit('POST', { clientId: getClientId(), label: getClientLabel() }),
  );

export const releaseLease = (projectId: string) =>
  request<{ lease: LeaseSnapshot }>(
    `/api/projects/${encodeURIComponent(projectId)}/lease/release`,
    jsonInit('POST', { clientId: getClientId() }),
  );

export function releaseLeaseKeepalive(projectId: string): void {
  const url = `/api/projects/${encodeURIComponent(projectId)}/lease/release`;
  const payload = JSON.stringify({ clientId: getClientId() });
  try {
    void fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-wg-client-id': getClientId(),
      },
      body: payload,
      keepalive: true,
    });
  } catch {
    // Best-effort release on unload.
  }
}

// --- Global secrets (values are never returned) ---

export const listGlobalSecrets = () => request<{ keys: string[] }>('/api/secrets');

export const setGlobalSecrets = (secrets: Record<string, string>) =>
  request<{ keys: string[] }>('/api/secrets', jsonInit('PUT', { secrets }));

export const deleteGlobalSecret = (key: string) =>
  request<{ deleted: boolean; keys: string[] }>(`/api/secrets/${encodeURIComponent(key)}`, { method: 'DELETE' });

// --- Project secrets (values are never returned) ---

export const listSecrets = (projectId: string) =>
  request<{ keys: string[] }>(`/api/projects/${encodeURIComponent(projectId)}/secrets`);

export const setSecrets = (projectId: string, secrets: Record<string, string>) =>
  request<{ keys: string[] }>(`/api/projects/${encodeURIComponent(projectId)}/secrets`, jsonInit('PUT', { secrets }));

export const deleteSecret = (projectId: string, key: string) =>
  request<{ deleted: boolean; keys: string[] }>(
    `/api/projects/${encodeURIComponent(projectId)}/secrets/${encodeURIComponent(key)}`,
    { method: 'DELETE' },
  );

// --- Graphs, kinds, and legacy path helpers ---

export const getProject = (project?: ProjectTarget | string | null) => {
  const target = normalizeTarget(project);
  if (target?.kind === 'managed') {
    return getManagedProject(target.id).then((res) => res.state);
  }
  return request<ProjectState>(withProjectQuery('/api/project', target?.path));
};

export type ProjectMode = 'edit' | 'run';

export const getProjectMode = (project?: ProjectTarget | string | null) => {
  const target = normalizeTarget(project);
  if (target?.kind === 'managed') {
    return request<{ mode: ProjectMode; sessionRunId?: string }>(`/api/projects/${encodeURIComponent(target.id)}/mode`);
  }
  return request<{ mode: ProjectMode; sessionRunId?: string }>(withProjectQuery('/api/project/mode', target?.path));
};

export const setProjectMode = (mode: ProjectMode, project?: ProjectTarget | string | null, graph?: GraphRecord) => {
  const target = normalizeTarget(project);
  if (target?.kind === 'managed') {
    return request<{ mode: ProjectMode; run?: PersistentRun }>(
      `/api/projects/${encodeURIComponent(target.id)}/mode`,
      jsonInit('POST', { mode, ...(graph ? { graph } : {}) }),
    );
  }
  return request<{ mode: ProjectMode; run?: PersistentRun }>(
    '/api/project/mode',
    jsonInit('POST', { mode, ...(target?.path ? { project: target.path } : {}), ...(graph ? { graph } : {}) }),
  );
};

export const examplePath = (name: string) =>
  request<{ path: string }>(`/api/example?name=${encodeURIComponent(name)}`);

export const openProject = (path: string) =>
  request<ProjectState>('/api/project/open', jsonInit('POST', { path }));

export const closeProject = (project?: string | null) =>
  request<ProjectState>(
    '/api/project/close',
    project ? jsonInit('POST', { project }) : { method: 'POST' },
  );

export const readGraph = (graphPath: string, project?: ProjectTarget | string | null) => {
  const target = normalizeTarget(project);
  const query = `path=${encodeURIComponent(graphPath)}`;
  const url =
    target?.kind === 'managed'
      ? `/api/projects/${encodeURIComponent(target.id)}/graph?${query}`
      : withProjectQuery(`/api/project/graph?${query}`, target?.path);
  return request<GraphFile>(url);
};

export const saveGraph = (
  project: ProjectTarget | string,
  graphPath: string,
  document: GraphDocument,
  layout?: LayoutDocument,
) => {
  const target = normalizeTarget(project);
  if (target?.kind === 'managed') {
    return request<{ saved: boolean }>(
      `/api/projects/${encodeURIComponent(target.id)}/graph`,
      jsonInit('POST', { path: graphPath, document, layout }),
    );
  }
  return request<{ saved: boolean }>(
    '/api/project/graph',
    jsonInit('POST', { project: target?.path, path: graphPath, document, layout }),
  );
};

export const deleteGraph = (graphPath: string, project?: ProjectTarget | string | null) => {
  const target = normalizeTarget(project);
  const query = `path=${encodeURIComponent(graphPath)}`;
  const url =
    target?.kind === 'managed'
      ? `/api/projects/${encodeURIComponent(target.id)}/graph?${query}`
      : withProjectQuery(`/api/project/graph?${query}`, target?.path);
  return request<{ deleted: boolean }>(url, { method: 'DELETE' });
};

export const getInterfaces = (project?: ProjectTarget | string | null) =>
  request<{ graphs: GraphInterface[] }>(projectEndpoint(normalizeTarget(project), '/interfaces', '/api/project/interfaces'));

export const getProjectGraphs = (project?: ProjectTarget | string | null) =>
  request<{ graphs: Record<string, GraphRecord> }>(projectEndpoint(normalizeTarget(project), '/graphs', '/api/project/graphs'));

export const getKinds = (project?: ProjectTarget | string | null) =>
  request<KindsResponse>(projectEndpoint(normalizeTarget(project), '/kinds', '/api/kinds'));

export function projectEventsUrl(project: ProjectTarget): string {
  if (project.kind === 'managed') {
    return `/api/projects/${encodeURIComponent(project.id)}/events`;
  }
  return `/api/project/events?project=${encodeURIComponent(project.path)}`;
}

export function kindViewUrl(rawUrl: string, project: ProjectTarget): string {
  const sep = rawUrl.includes('?') ? '&' : '?';
  if (project.kind === 'managed') {
    return `${rawUrl}${sep}projectId=${encodeURIComponent(project.id)}`;
  }
  return `${rawUrl}${sep}project=${encodeURIComponent(project.path)}`;
}
