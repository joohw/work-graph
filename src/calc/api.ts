import { serializeDocument, type GraphDocument } from '../graph/store';
import type { RunResult } from './calc';

// Names of the weight files in the backend's weights/ folder, for the 读取 node's file picker.
export async function listWeights(): Promise<string[]> {
  const response = await fetch('/api/weights');
  const body = (await response.json()) as { files?: string[] };
  return body.files ?? [];
}

// Sends the graph to the local backend and returns its values and timing.
export async function runGraph(doc: GraphDocument): Promise<RunResult> {
  const response = await fetch('/api/run', {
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
