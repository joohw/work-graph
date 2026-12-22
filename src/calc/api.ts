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
