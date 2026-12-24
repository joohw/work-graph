import type { GraphRecord } from '../../engine/types';
import { serializeDocument, type GraphDocument } from '../graph/store';
import type { ProjectTarget } from '../project/api';
import { getClientId } from '../project/client';
import type { RunResult } from './calc';
import { translate } from '../i18n';

// Names of the weight files in the project folder or backend weights/ folder, for the 读取 node's file picker.
export async function listWeights(project?: ProjectTarget | string | null): Promise<string[]> {
  let url = '/api/weights';
  if (typeof project === 'string' && project) {
    url = `/api/weights?project=${encodeURIComponent(project)}`;
  } else if (project && typeof project === 'object') {
    url =
      project.kind === 'managed'
        ? `/api/projects/${encodeURIComponent(project.id)}/weights`
        : `/api/weights?project=${encodeURIComponent(project.path)}`;
  }
  const response = await fetch(url);
  const body = (await response.json()) as { files?: string[] };
  return body.files ?? [];
}

export type PersistentRunStatus =
  | 'pending'
  | 'running'
  | 'paused'
  | 'stopping'
  | 'stopped'
  | 'succeeded'
  | 'failed';

export interface PersistentRun {
  id: string;
  mode: 'play' | 'test';
  status: PersistentRunStatus;
  graphPath?: string;
  createdAt?: number;
  startedAt?: number;
  endedAt?: number;
  error?: { code: string; message: string; line?: number };
}

export interface RunDetail extends PersistentRun {
  graph: GraphRecord;
  modules?: Record<string, GraphRecord>;
}

function runBaseUrl(projectId?: string | null): string {
  return projectId ? `/api/projects/${encodeURIComponent(projectId)}/runs` : '/api/runs';
}

async function jsonRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!headers.has('x-wg-client-id')) {
    headers.set('x-wg-client-id', getClientId());
  }
  let response: Response;
  try {
    response = await fetch(url, { ...init, headers });
  } catch {
    throw new Error(translate('error.backendUnreachable'));
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error(translate('error.backendUnreachableHttp', { status: response.status }));
  }
  if (!response.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${response.status}`);
  return body as T;
}

export interface RunsListState {
  runs: PersistentRun[];
  clearedGraphs: Record<string, number>;
}

function runsCollectionUrl(project?: ProjectTarget | string | null): string {
  if (typeof project === 'string' && project) {
    return `/api/runs?project=${encodeURIComponent(project)}`;
  }
  if (project && typeof project === 'object') {
    return project.kind === 'managed'
      ? `/api/projects/${encodeURIComponent(project.id)}/runs`
      : `/api/runs?project=${encodeURIComponent(project.path)}`;
  }
  return '/api/runs';
}

export async function listRunsState(project?: ProjectTarget | string | null): Promise<RunsListState> {
  const body = await jsonRequest<{ runs?: PersistentRun[]; clearedGraphs?: Record<string, number> }>(
    runsCollectionUrl(project),
  );
  return {
    runs: body.runs ?? [],
    clearedGraphs: body.clearedGraphs ?? {},
  };
}

export async function listRuns(project?: ProjectTarget | string | null): Promise<PersistentRun[]> {
  const state = await listRunsState(project);
  return state.runs;
}

export async function clearProjectResults(
  project?: ProjectTarget | string | null,
  graphPath?: string | null,
): Promise<{ clearedAt: number; graphPath: string; clearedGraphs: Record<string, number> }> {
  const managedId = typeof project === 'object' && project?.kind === 'managed' ? project.id : undefined;
  const legacyPath =
    typeof project === 'string' ? project : typeof project === 'object' && project?.kind === 'path' ? project.path : undefined;
  const url = managedId ? `/api/projects/${encodeURIComponent(managedId)}/runs/clear` : '/api/runs/clear';
  return jsonRequest(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      ...(graphPath ? { graphPath } : {}),
      ...(legacyPath ? { project: legacyPath } : {}),
    }),
  });
}

// Start a persistent run (returns immediately with a run id) so it can be paused, stepped and resumed. A paused start
// holds before its first un-reused node. When `baseRunId` is given, clean settled nodes from that run are reused.
export async function startRun(
  doc: GraphDocument,
  mode: 'play' | 'test' = 'play',
  paused = false,
  baseRunId?: string,
  project?: ProjectTarget | string | null,
  graphPath?: string | null,
  trigger?: { nodeId: string; payload?: unknown },
  options?: { sessionId?: string; retryFailed?: boolean },
): Promise<PersistentRun> {
  const managedId = typeof project === 'object' && project?.kind === 'managed' ? project.id : undefined;
  const legacyPath =
    typeof project === 'string' ? project : typeof project === 'object' && project?.kind === 'path' ? project.path : undefined;
  const body = await jsonRequest<{ run: PersistentRun }>(runBaseUrl(managedId), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      mode,
      graph: serializeDocument(doc),
      paused,
      ...(baseRunId ? { baseRunId } : {}),
      ...(graphPath ? { graphPath } : {}),
      ...(legacyPath ? { project: legacyPath } : {}),
      ...(trigger ? { trigger } : {}),
      ...(options?.sessionId ? { sessionId: options.sessionId } : {}),
      ...(options?.retryFailed ? { retryFailed: true } : {}),
    }),
  });
  return body.run;
}

export async function getRun(id: string, projectId?: string | null): Promise<PersistentRun> {
  const body = await jsonRequest<{ run: PersistentRun }>(`${runBaseUrl(projectId)}/${encodeURIComponent(id)}`);
  return body.run;
}

export async function getRunDetail(id: string, projectId?: string | null): Promise<RunDetail> {
  const body = await jsonRequest<{ run: RunDetail }>(`${runBaseUrl(projectId)}/${encodeURIComponent(id)}`);
  return body.run;
}

// The state of a run as it executes: the results settled so far, and the keys of the nodes executing now. Once the
// run has ended, `result` is its final result, or `error` says why there is none.
export interface RunProgress {
  run: PersistentRun;
  running: string[];
  busy?: boolean;
  result: RunResult;
  error?: string;
}

export async function getRunResult(id: string, projectId?: string | null): Promise<RunProgress> {
  return jsonRequest(`${runBaseUrl(projectId)}/${encodeURIComponent(id)}/result`);
}

export function isRunEnded(status: PersistentRunStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'stopped';
}

export async function pauseRun(id: string, projectId?: string | null): Promise<PersistentRun> {
  const body = await jsonRequest<{ run: PersistentRun }>(`${runBaseUrl(projectId)}/${encodeURIComponent(id)}/pause`, {
    method: 'POST',
  });
  return body.run;
}

export async function resumeRun(id: string, projectId?: string | null): Promise<PersistentRun> {
  const body = await jsonRequest<{ run: PersistentRun }>(`${runBaseUrl(projectId)}/${encodeURIComponent(id)}/resume`, {
    method: 'POST',
  });
  return body.run;
}

// Runs the next top-level node (with its block) of a paused run.
export async function stepNode(id: string, projectId?: string | null): Promise<PersistentRun> {
  const body = await jsonRequest<{ run: PersistentRun }>(`${runBaseUrl(projectId)}/${encodeURIComponent(id)}/step`, {
    method: 'POST',
  });
  return body.run;
}

// Runs the nodes of the next layer of a paused run.
export async function stepLayer(id: string, projectId?: string | null): Promise<PersistentRun> {
  const body = await jsonRequest<{ run: PersistentRun }>(`${runBaseUrl(projectId)}/${encodeURIComponent(id)}/layer`, {
    method: 'POST',
  });
  return body.run;
}

export async function stopRun(id: string, projectId?: string | null): Promise<PersistentRun> {
  const body = await jsonRequest<{ run: PersistentRun }>(`${runBaseUrl(projectId)}/${encodeURIComponent(id)}/stop`, {
    method: 'POST',
  });
  return body.run;
}
