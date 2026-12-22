import { serializeDocument, type GraphDocument } from '../graph/store';
import type { RunResult } from './calc';

// Names of the weight files in the backend's weights/ folder, for the 读取 node's file picker.
export async function listWeights(): Promise<string[]> {
  const response = await fetch('/api/weights');
  const body = (await response.json()) as { files?: string[] };
  return body.files ?? [];
}

// Sends the graph to the local backend and returns its values and timing.
export function runGraph(doc: GraphDocument): Promise<RunResult> {
  return postGraph('/api/run', doc);
}

// Tests the graph: its test inputs are given to its 入口 nodes instead of its own sources.
export function testGraph(doc: GraphDocument): Promise<RunResult> {
  return postGraph('/api/test', doc);
}

async function postGraph(route: string, doc: GraphDocument): Promise<RunResult> {
  const response = await fetch(route, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(serializeDocument(doc)),
  });
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    // The dev server answers with an empty body when the backend is not listening.
    throw new Error(`计算后端没有响应（HTTP ${response.status}），请确认已运行 npm run server`);
  }
  if (!response.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${response.status}`);
  return body as RunResult;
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
  error?: { code: string; message: string; line?: number };
}

async function jsonRequest<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch {
    throw new Error('计算后端没有响应，请确认已运行 npm run server');
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    throw new Error(`计算后端没有响应（HTTP ${response.status}），请确认已运行 npm run server`);
  }
  if (!response.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${response.status}`);
  return body as T;
}

// Start a persistent run (returns immediately with a run id) so it can be paused, stepped and resumed. A paused start
// holds before its first node.
export async function startRun(doc: GraphDocument, mode: 'play' | 'test' = 'play', paused = false): Promise<PersistentRun> {
  const body = await jsonRequest<{ run: PersistentRun }>('/api/runs', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode, graph: serializeDocument(doc), paused }),
  });
  return body.run;
}

export async function getRun(id: string): Promise<PersistentRun> {
  const body = await jsonRequest<{ run: PersistentRun }>(`/api/runs/${encodeURIComponent(id)}`);
  return body.run;
}

// The state of a run as it executes: the results settled so far, and the keys of the nodes executing now. Once the
// run has ended, `result` is its final result, or `error` says why there is none.
export interface RunProgress {
  run: PersistentRun;
  running: string[];
  result: RunResult;
  error?: string;
}

export async function getRunResult(id: string): Promise<RunProgress> {
  return jsonRequest(`/api/runs/${encodeURIComponent(id)}/result`);
}

export function isRunEnded(status: PersistentRunStatus): boolean {
  return status === 'succeeded' || status === 'failed' || status === 'stopped';
}

export async function pauseRun(id: string): Promise<PersistentRun> {
  const body = await jsonRequest<{ run: PersistentRun }>(`/api/runs/${encodeURIComponent(id)}/pause`, {
    method: 'POST',
  });
  return body.run;
}

export async function resumeRun(id: string): Promise<PersistentRun> {
  const body = await jsonRequest<{ run: PersistentRun }>(`/api/runs/${encodeURIComponent(id)}/resume`, {
    method: 'POST',
  });
  return body.run;
}

// Runs the next top-level node (with its block) of a paused run.
export async function stepNode(id: string): Promise<PersistentRun> {
  const body = await jsonRequest<{ run: PersistentRun }>(`/api/runs/${encodeURIComponent(id)}/step`, { method: 'POST' });
  return body.run;
}

// Runs the nodes of the next layer of a paused run.
export async function stepLayer(id: string): Promise<PersistentRun> {
  const body = await jsonRequest<{ run: PersistentRun }>(`/api/runs/${encodeURIComponent(id)}/layer`, { method: 'POST' });
  return body.run;
}

export async function stopRun(id: string): Promise<PersistentRun> {
  const body = await jsonRequest<{ run: PersistentRun }>(`/api/runs/${encodeURIComponent(id)}/stop`, {
    method: 'POST',
  });
  return body.run;
}
