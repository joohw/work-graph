import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { isGraphRecord } from '../engine/blocks';
import type { GraphRecord } from '../engine';
import { usecaseOf } from './examples';

// A project folder holds many graph documents. Any *.wg.json file is a graph; the
// single-document work-graph.json from the first version is still accepted as one.
export const GRAPH_SUFFIX = '.wg.json';
// A graph's layout is a sibling file: main.wg.json has main.layout.json.
export const LAYOUT_SUFFIX = '.layout.json';
const GRAPH_TAIL = /(\.wg)?\.json$/i;
const LEGACY_GRAPH_FILE = 'work-graph.json';

const JSON_NAME = /\.json$/i;
const WALK_SKIP = new Set(['node_modules', '.git', 'dist', 'data']);
const MAX_LISTED = 500;
const MAX_WALK_DEPTH = 6;

export interface ProjectState {
  path: string | null;
  // The use case the folder is, which decides the node kinds it has; null for any other folder.
  usecase: string | null;
  graphs: string[];
}

export interface GraphPort {
  id: string;
  label: string;
}

export interface GraphInterface {
  path: string;
  inputs: GraphPort[];
  outputs: GraphPort[];
}

// The project folder is process-wide state: one work-graph app per local backend.
let projectPath: string | null = null;
let watcher: fs.FSWatcher | null = null;
let watchTimer: NodeJS.Timeout | null = null;
const pendingChanges = new Set<string>();
// Last seen text per file, so a watch event only notifies when the content actually changed.
const knownText = new Map<string, string | null>();
const listeners = new Set<(changed: string) => void>();

export function projectDir(): string | null {
  return projectPath;
}

export function isGraphFile(name: string): boolean {
  return name.endsWith(GRAPH_SUFFIX) || name === LEGACY_GRAPH_FILE;
}

// All .json files under the project, relative to it and '/'-separated.
function walkJsonFiles(): string[] {
  if (!projectPath) return [];
  const root = projectPath;
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > MAX_WALK_DEPTH || out.length >= MAX_LISTED) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= MAX_LISTED) return;
      if (entry.name.startsWith('.') || WALK_SKIP.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (JSON_NAME.test(entry.name)) out.push(path.relative(root, full).split(path.sep).join('/'));
    }
  };
  walk(root, 0);
  return out.sort();
}

export function listGraphFiles(): string[] {
  return walkJsonFiles().filter((rel) => isGraphFile(path.basename(rel)));
}

// JSON files a 读取 node can pick: graph documents are excluded.
export function listProjectJsonFiles(): string[] {
  return walkJsonFiles().filter((rel) => !isGraphFile(path.basename(rel)));
}

export function projectState(): ProjectState {
  return { path: projectPath, usecase: usecaseOf(projectPath), graphs: projectPath ? listGraphFiles() : [] };
}

export function openProject(dir: string): ProjectState {
  const resolved = path.resolve(dir);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new Error(`文件夹不存在：${resolved}`);
  }
  if (!stat.isDirectory()) throw new Error(`不是文件夹：${resolved}`);
  projectPath = resolved;
  startWatching();
  return projectState();
}

export function closeProject(): void {
  projectPath = null;
  stopWatching();
}

// Resolves a document-relative file inside the project, refusing anything outside it.
export function resolveProjectFile(relative: string): string {
  if (!projectPath) throw new Error('没有打开项目文件夹');
  const clean = relative.replace(/\\/g, '/');
  if (
    clean.length === 0 ||
    clean.startsWith('/') ||
    /^[a-zA-Z]:/.test(clean) ||
    clean.split('/').includes('..')
  ) {
    throw new Error('文件必须在项目文件夹内');
  }
  const full = path.resolve(projectPath, clean);
  if (full !== projectPath && !full.startsWith(projectPath + path.sep)) {
    throw new Error('文件必须在项目文件夹内');
  }
  if (!JSON_NAME.test(full)) throw new Error('只能读取 .json 文件');
  return full;
}

function resolveGraphFile(relative: string): string {
  const full = resolveProjectFile(relative);
  if (!isGraphFile(path.basename(full))) {
    throw new Error(`图文件名必须以 ${GRAPH_SUFFIX} 结尾`);
  }
  return full;
}

export function readGraph(relative: string): unknown {
  // Tolerate a UTF-8 BOM from editors that still write one.
  const text = fs.readFileSync(resolveGraphFile(relative), 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(text) as unknown;
}

export function layoutPathOf(graphRelative: string): string {
  return graphRelative.replace(GRAPH_TAIL, LAYOUT_SUFFIX);
}

// The layout of a graph, or null when the graph has none yet.
export function readLayout(graphRelative: string): unknown {
  const file = resolveProjectFile(layoutPathOf(graphRelative));
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(text) as unknown;
}

// The interface of a graph: its 入口/出口 placeholder nodes become input/output ports.
function graphInterfaceOf(document: unknown, graphPath: string): GraphInterface {
  const ports = (type: string, fallback: string): GraphPort[] => {
    const nodes = (document as { nodes?: unknown })?.nodes;
    if (!Array.isArray(nodes)) return [];
    return nodes.flatMap((raw) => {
      if (typeof raw !== 'object' || raw === null) return [];
      const node = raw as { id?: unknown; type?: unknown; data?: { label?: unknown } };
      if (node.type !== type || typeof node.id !== 'string') return [];
      const label = typeof node.data?.label === 'string' ? node.data.label : fallback;
      return [{ id: node.id, label }];
    });
  };
  return {
    path: graphPath,
    inputs: ports('boundaryIn', '入口'),
    outputs: ports('boundaryOut', '出口'),
  };
}

export function listInterfaces(): GraphInterface[] {
  const out: GraphInterface[] = [];
  for (const graph of listGraphFiles()) {
    try {
      out.push(graphInterfaceOf(readGraph(graph), graph));
    } catch {
      // Skip files that are not readable graphs right now.
    }
  }
  return out;
}

// Every readable graph file in the open project, so the view can hold the full module AST for dirty analysis.
export function readAllGraphs(): Record<string, GraphRecord> {
  const out: Record<string, GraphRecord> = {};
  for (const graph of listGraphFiles()) {
    try {
      const raw = readGraph(graph);
      if (isGraphRecord(raw)) out[graph] = { nodes: raw.nodes, edges: raw.edges };
    } catch {
      // Skip files that are not readable graphs right now.
    }
  }
  return out;
}

// Writes a graph and, when given, its layout. A file whose content is unchanged is not written, so a layout-only
// change leaves the graph file alone.
export function saveGraph(relative: string, document: unknown, layout?: unknown): void {
  writeJson(resolveGraphFile(relative), document);
  if (layout !== undefined) writeJson(resolveProjectFile(layoutPathOf(relative)), layout);
}

function writeJson(file: string, value: unknown): void {
  const text = `${JSON.stringify(value, null, 2)}\n`;

  let existing: string | null = null;
  try {
    existing = fs.readFileSync(file, 'utf8');
  } catch {
    // New file.
  }
  if (existing === text) return;

  // Never silently destroy a file we cannot parse: keep a backup first.
  if (existing !== null && existing.trim() !== '') {
    try {
      JSON.parse(existing);
    } catch {
      fs.writeFileSync(`${file}.bak-${Date.now()}`, existing, 'utf8');
    }
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
}

export function deleteGraph(relative: string): void {
  fs.unlinkSync(resolveGraphFile(relative));
  fs.rmSync(resolveProjectFile(layoutPathOf(relative)), { force: true });
}

// Subscribes to graph file changes (used by the SSE endpoint). Returns an unsubscribe function.
export function onProjectChange(listener: (changed: string) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function stopWatching(): void {
  watcher?.close();
  watcher = null;
  if (watchTimer) {
    clearTimeout(watchTimer);
    watchTimer = null;
  }
  pendingChanges.clear();
  knownText.clear();
}

function readText(rel: string): string | null {
  if (!projectPath) return null;
  try {
    return fs.readFileSync(path.join(projectPath, rel), 'utf8');
  } catch {
    return null;
  }
}

// A layout change is announced as a change of its graph, so the view reloads the graph together with its layout.
function announce(rel: string): void {
  const graph = rel.endsWith(LAYOUT_SUFFIX) ? `${rel.slice(0, -LAYOUT_SUFFIX.length)}${GRAPH_SUFFIX}` : rel;
  for (const listener of listeners) listener(graph);
}

function checkChanged(rel: string): void {
  const text = readText(rel);
  const known = knownText.get(rel) ?? null;
  if (text === null) {
    if (!knownText.has(rel) || known === null) return;
    knownText.delete(rel);
    announce(rel);
    return;
  }
  knownText.set(rel, text);
  if (text !== known) announce(rel);
}

function startWatching(): void {
  stopWatching();
  if (!projectPath) return;
  for (const rel of walkJsonFiles()) knownText.set(rel, readText(rel));
  const onEvent = (_event: string, filename: string | Buffer | null) => {
    if (!filename) return;
    const rel = filename.toString().split(path.sep).join('/');
    if (!JSON_NAME.test(rel)) return;
    pendingChanges.add(rel);
    if (watchTimer) clearTimeout(watchTimer);
    watchTimer = setTimeout(() => {
      watchTimer = null;
      for (const changed of pendingChanges) checkChanged(changed);
      pendingChanges.clear();
    }, 150);
  };
  try {
    // Recursive watching needs Windows or macOS; elsewhere only the top level is watched.
    watcher = fs.watch(projectPath, { recursive: true }, onEvent);
  } catch {
    try {
      watcher = fs.watch(projectPath, onEvent);
    } catch {
      watcher = null;
    }
  }
}

// Native folder picker. Only Windows is supported; other systems type the path instead.
// Concurrent calls share one dialog instead of stacking several.
let pendingPick: Promise<string | null> | null = null;

export function pickFolder(): Promise<string | null> {
  if (pendingPick) return pendingPick;
  pendingPick = pickFolderOnce().finally(() => {
    pendingPick = null;
  });
  return pendingPick;
}

function pickFolderOnce(): Promise<string | null> {
  if (process.platform !== 'win32') {
    return Promise.reject(new Error('当前系统不支持原生文件夹选择，请手动输入路径'));
  }
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms | Out-Null',
    '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
    "$dialog.Description = '选择 work-graph 项目文件夹'",
    "if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dialog.SelectedPath) }",
  ].join('; ');
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-STA', '-Command', script],
      { timeout: 5 * 60 * 1000 },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout.trim() || null);
      },
    );
  });
}
