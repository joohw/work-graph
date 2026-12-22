import fs from 'node:fs';
import path from 'node:path';
import type { Host } from '../engine';
import { kindsOf } from '../examples/kinds';
import { usecaseOf } from './examples';
import { listProjectJsonFiles, projectDir, readGraph, resolveProjectFile } from './project';

// Weights are JSON files in the project folder when one is open, else in weights/ next to the server
// (written by scripts/train_mnist.py). A 读取 node only ever reads .json files.
const WEIGHTS_DIR = path.resolve(process.cwd(), 'weights');
const WEIGHTS_NAME = /^[\w.-]+\.json$/;

// Names a 读取 node can pick from: files in the project folder, or in weights/ without a project.
export function listWeightFiles(): string[] {
  if (projectDir()) return listProjectJsonFiles();
  try {
    return fs
      .readdirSync(WEIGHTS_DIR)
      .filter((name) => WEIGHTS_NAME.test(name))
      .sort();
  } catch {
    return [];
  }
}

// Parsed weight files, keyed by full path. A file is read again only when its modification time changes,
// so several 读取 nodes over the same file parse it once.
const weightsCache = new Map<string, { mtimeMs: number; data: Record<string, unknown> }>();

function weightsPath(file: string): string {
  if (projectDir()) return resolveProjectFile(file);
  if (!WEIGHTS_NAME.test(file)) throw new Error('文件必须是 weights 文件夹里的 .json 文件名');
  return path.join(WEIGHTS_DIR, file);
}

function readWeights(file: string): Record<string, unknown> {
  const full = weightsPath(file);
  let mtimeMs: number;
  try {
    mtimeMs = fs.statSync(full).mtimeMs;
  } catch {
    throw new Error(
      projectDir() ? `读不到 ${file}，请确认文件在项目文件夹里` : `读不到 weights/${file}，请先运行 scripts/train_mnist.py`,
    );
  }
  const cached = weightsCache.get(full);
  if (cached && cached.mtimeMs === mtimeMs) return cached.data;
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(full, 'utf8'));
  } catch {
    throw new Error(`${file} 不是有效的 JSON`);
  }
  const data = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  weightsCache.set(full, { mtimeMs, data });
  return data;
}

// What the engine may read outside the graph: other graph files in the project, and weight files.
export const host: Host = {
  // Read on every use: the kinds follow the project folder open now.
  get kinds() {
    return kindsOf(usecaseOf(projectDir()));
  },
  readModule: (file) => readGraph(file),
  readWeights,
};
