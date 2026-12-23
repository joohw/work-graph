import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { isGraphRecord } from '../engine/blocks';
import { Fault, type GraphRecord } from '../engine';
import { isBuiltInExample, usecaseOf } from './examples';

// A project folder holds many graph documents. Any *.wg.json file is a graph; the
// single-document work-graph.json from the first version is still accepted as one.
export const GRAPH_SUFFIX = '.wg.json';
// A graph's layout is a sibling file: main.wg.json has main.layout.json.
export const LAYOUT_SUFFIX = '.layout.json';
const GRAPH_TAIL = /(\.wg)?\.json$/i;
const LEGACY_GRAPH_FILE = 'work-graph.json';

const JSON_NAME = /\.json$/i;
const KIND_FILE_NAME = /\.(json|ts|mts|tsx|js|jsx|mjs)$/i;
const WALK_SKIP = new Set(['node_modules', '.git', 'dist', 'data', 'kinds']);
const MAX_LISTED = 500;
const MAX_WALK_DEPTH = 6;

export interface ProjectState {
  path: string | null;
  // The use case the folder is, which decides the node kinds it has; null for any other folder.
  usecase: string | null;
  graphs: string[];
  // Built-in examples are read-only in the app; editing them is a development-time source change.
  readOnly: boolean;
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

export interface ProjectGraphEvent {
  type: 'graph.updated' | 'graph.deleted';
  path: string;
  document?: unknown;
  layout?: unknown;
  sourceClientId?: string;
  graphs: string[];
  interfaces: GraphInterface[];
}

interface ProjectSession {
  key: string;
  dir: string;
  watcher: fs.FSWatcher | null;
  watchTimer: NodeJS.Timeout | null;
  pendingChanges: Set<string>;
  // Last seen text per file, so a watch event only notifies when the content actually changed.
  knownText: Map<string, string | null>;
  listeners: Set<(changed: string) => void>;
  snapshotListeners: Set<(event: ProjectGraphEvent) => void>;
}

// Each opened folder gets its own session so multiple browser tabs can work on different projects simultaneously.
// `defaultProjectKey` preserves single-project fallback for callers (e.g. MCP) that omit an explicit `project`.
const sessions = new Map<string, ProjectSession>();
let defaultProjectKey: string | null = null;
let kindsChangeHandler: ((projectPath: string) => Promise<void> | void) | null = null;

export function projectKey(dir: string): string {
  const resolved = path.resolve(dir);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function defaultSession(): ProjectSession | null {
  return defaultProjectKey ? (sessions.get(defaultProjectKey) ?? null) : null;
}

function ensureSession(dir: string): ProjectSession {
  const resolved = path.resolve(dir);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new Error(`文件夹不存在：${resolved}`);
  }
  if (!stat.isDirectory()) throw new Error(`不是文件夹：${resolved}`);
  const key = projectKey(resolved);
  const existing = sessions.get(key);
  if (existing) return existing;
  const session: ProjectSession = {
    key,
    dir: resolved,
    watcher: null,
    watchTimer: null,
    pendingChanges: new Set(),
    knownText: new Map(),
    listeners: new Set(),
    snapshotListeners: new Set(),
  };
  sessions.set(key, session);
  startWatching(session);
  return session;
}

function resolveSession(dir?: string | null): ProjectSession | null {
  if (dir === undefined) return defaultSession();
  if (dir === null || !dir.trim()) return null;
  return ensureSession(dir);
}

function requireSession(dir?: string | null): ProjectSession {
  const session = resolveSession(dir);
  if (!session) throw new Error('没有打开项目文件夹');
  return session;
}

export function projectDir(dir?: string | null): string | null {
  if (dir === undefined) return defaultSession()?.dir ?? null;
  if (dir === null || !dir.trim()) return null;
  return path.resolve(dir);
}

export function isGraphFile(name: string): boolean {
  return name.endsWith(GRAPH_SUFFIX) || name === LEGACY_GRAPH_FILE;
}

// All .json files under the project, relative to it and '/'-separated.
function walkJsonFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string, depth: number) => {
    if (depth > MAX_WALK_DEPTH || out.length >= MAX_LISTED) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= MAX_LISTED) return;
      if (entry.name.startsWith('.') || WALK_SKIP.has(entry.name)) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (JSON_NAME.test(entry.name)) out.push(path.relative(dir, full).split(path.sep).join('/'));
    }
  };
  walk(dir, 0);
  return out.sort();
}

export function listGraphFiles(dir?: string | null): string[] {
  const session = resolveSession(dir);
  if (!session) return [];
  return walkJsonFiles(session.dir).filter((rel) => isGraphFile(path.basename(rel)));
}

// JSON files a 读取 node can pick: graph documents are excluded.
export function listProjectJsonFiles(dir?: string | null): string[] {
  const session = resolveSession(dir);
  if (!session) return [];
  return walkJsonFiles(session.dir).filter((rel) => !isGraphFile(path.basename(rel)));
}

export function projectState(dir?: string | null): ProjectState {
  const session = resolveSession(dir);
  if (!session) return { path: null, usecase: null, graphs: [], readOnly: false };
  return {
    path: session.dir,
    usecase: usecaseOf(session.dir),
    graphs: listGraphFiles(session.dir),
    readOnly: isBuiltInExample(session.dir),
  };
}

// Refuses every graph write into a built-in example. Kept as the single guard behind the HTTP API and MCP tools.
export function assertProjectWritable(dir?: string | null): void {
  const session = resolveSession(dir);
  if (session && isBuiltInExample(session.dir)) {
    throw new Fault('project.read_only', '内置示例为只读，只能在开发阶段修改仓库中的示例文件');
  }
}

export function openProject(dir: string): ProjectState {
  const session = ensureSession(dir);
  defaultProjectKey = session.key;
  return projectState(session.dir);
}

export function closeProject(dir?: string | null): void {
  const key = dir === undefined ? defaultProjectKey : dir ? projectKey(dir) : null;
  if (!key) {
    if (dir === undefined) defaultProjectKey = null;
    return;
  }
  const session = sessions.get(key);
  if (session) {
    stopWatching(session);
    session.listeners.clear();
    sessions.delete(key);
  }
  if (defaultProjectKey === key) defaultProjectKey = null;
}

// Resolves a document-relative file inside the project, refusing anything outside it.
export function resolveProjectFile(relative: string, dir?: string | null): string {
  const session = requireSession(dir);
  const clean = relative.replace(/\\/g, '/');
  if (
    clean.length === 0 ||
    clean.startsWith('/') ||
    /^[a-zA-Z]:/.test(clean) ||
    clean.split('/').includes('..')
  ) {
    throw new Error('文件必须在项目文件夹内');
  }
  const full = path.resolve(session.dir, clean);
  if (full !== session.dir && !full.startsWith(session.dir + path.sep)) {
    throw new Error('文件必须在项目文件夹内');
  }
  if (!JSON_NAME.test(full)) throw new Error('只能读取 .json 文件');
  return full;
}

function resolveGraphFile(relative: string, dir?: string | null): string {
  const full = resolveProjectFile(relative, dir);
  if (!isGraphFile(path.basename(full))) {
    throw new Error(`图文件名必须以 ${GRAPH_SUFFIX} 结尾`);
  }
  return full;
}

export function readGraph(relative: string, dir?: string | null): unknown {
  // Tolerate a UTF-8 BOM from editors that still write one.
  const text = fs.readFileSync(resolveGraphFile(relative, dir), 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(text) as unknown;
}

export function layoutPathOf(graphRelative: string): string {
  return graphRelative.replace(GRAPH_TAIL, LAYOUT_SUFFIX);
}

// The layout of a graph, or null when the graph has none yet.
export function readLayout(graphRelative: string, dir?: string | null): unknown {
  const file = resolveProjectFile(layoutPathOf(graphRelative), dir);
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

export function listInterfaces(dir?: string | null): GraphInterface[] {
  const session = resolveSession(dir);
  if (!session) return [];
  const out: GraphInterface[] = [];
  for (const graph of listGraphFiles(session.dir)) {
    try {
      out.push(graphInterfaceOf(readGraph(graph, session.dir), graph));
    } catch {
      // Skip files that are not readable graphs right now.
    }
  }
  return out;
}

// Every readable graph file in the open project, so the view can hold the full module AST for dirty analysis.
export function readAllGraphs(dir?: string | null): Record<string, GraphRecord> {
  const session = resolveSession(dir);
  if (!session) return {};
  const out: Record<string, GraphRecord> = {};
  for (const graph of listGraphFiles(session.dir)) {
    try {
      const raw = readGraph(graph, session.dir);
      if (isGraphRecord(raw)) out[graph] = { nodes: raw.nodes, edges: raw.edges };
    } catch {
      // Skip files that are not readable graphs right now.
    }
  }
  return out;
}

function sessionRel(sessionDir: string, fullPath: string): string {
  return path.relative(sessionDir, fullPath).split(path.sep).join('/');
}

// Writes a graph and, when given, its layout. A file whose content is unchanged is not written, so a layout-only
// change leaves the graph file alone. Announces changes immediately to SSE subscribers so viewers do not wait on fs.watch debounce.
export function saveGraph(
  relative: string,
  document: unknown,
  layout?: unknown,
  dir?: string | null,
  sourceClientId?: string,
): void {
  assertProjectWritable(dir);
  const graphFile = resolveGraphFile(relative, dir);
  const graphText = writeJson(graphFile, document);
  const layoutFile = layout !== undefined ? resolveProjectFile(layoutPathOf(relative), dir) : null;
  const layoutText = layoutFile ? writeJson(layoutFile, layout) : null;
  if (graphText !== null || layoutText !== null) {
    const session = resolveSession(dir);
    if (session) {
      const graphRel = sessionRel(session.dir, graphFile);
      if (graphText !== null) session.knownText.set(graphRel, graphText);
      if (layoutFile && layoutText !== null) session.knownText.set(sessionRel(session.dir, layoutFile), layoutText);
      const resolvedLayout =
        layout !== undefined ? layout : (() => { try { return readLayout(graphRel, session.dir); } catch { return null; } })();
      emitGraphSnapshot(session, {
        type: 'graph.updated',
        path: graphRel,
        document,
        layout: resolvedLayout,
        ...(sourceClientId ? { sourceClientId } : {}),
        graphs: listGraphFiles(session.dir),
        interfaces: listInterfaces(session.dir),
      });
      announce(session, graphRel);
    }
  }
}

function writeJson(file: string, value: unknown): string | null {
  const text = `${JSON.stringify(value, null, 2)}\n`;

  let existing: string | null = null;
  try {
    existing = fs.readFileSync(file, 'utf8');
  } catch {
    // New file.
  }
  if (existing === text) return null;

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
  return text;
}

export function deleteGraph(relative: string, dir?: string | null, sourceClientId?: string): void {
  assertProjectWritable(dir);
  const graphFile = resolveGraphFile(relative, dir);
  const layoutFile = resolveProjectFile(layoutPathOf(relative), dir);
  fs.unlinkSync(graphFile);
  fs.rmSync(layoutFile, { force: true });
  const session = resolveSession(dir);
  if (session) {
    const graphRel = sessionRel(session.dir, graphFile);
    const layoutRel = sessionRel(session.dir, layoutFile);
    const hadGraph = session.knownText.get(graphRel) !== null;
    session.knownText.delete(graphRel);
    session.knownText.delete(layoutRel);
    if (hadGraph) {
      emitGraphSnapshot(session, {
        type: 'graph.deleted',
        path: graphRel,
        ...(sourceClientId ? { sourceClientId } : {}),
        graphs: listGraphFiles(session.dir),
        interfaces: listInterfaces(session.dir),
      });
      announce(session, graphRel);
    }
  }
}

// Registers a handler called before '__kinds__' is announced to SSE clients when files under kinds/ change.
export function setKindsChangeHandler(handler: ((projectPath: string) => Promise<void> | void) | null): void {
  kindsChangeHandler = handler;
}

// Subscribes to graph file and kind changes (used by the SSE endpoint). Returns an unsubscribe function.
export function onProjectChange(listener: (changed: string) => void, dir?: string | null): () => void {
  const session = resolveSession(dir);
  if (!session) return () => {};
  session.listeners.add(listener);
  return () => {
    session.listeners.delete(listener);
  };
}

export function onProjectSnapshot(listener: (event: ProjectGraphEvent) => void, dir?: string | null): () => void {
  const session = resolveSession(dir);
  if (!session) return () => {};
  session.snapshotListeners.add(listener);
  return () => {
    session.snapshotListeners.delete(listener);
  };
}

function emitGraphSnapshot(session: ProjectSession, event: ProjectGraphEvent): void {
  for (const listener of session.snapshotListeners) listener(event);
}

export function announceProjectChange(changed: string, dir?: string | null): void {
  const session = resolveSession(dir);
  if (!session) return;
  for (const listener of session.listeners) listener(changed);
}

function stopWatching(session: ProjectSession): void {
  session.watcher?.close();
  session.watcher = null;
  if (session.watchTimer) {
    clearTimeout(session.watchTimer);
    session.watchTimer = null;
  }
  session.pendingChanges.clear();
  session.knownText.clear();
}

function readText(dir: string, rel: string): string | null {
  try {
    return fs.readFileSync(path.join(dir, rel), 'utf8');
  } catch {
    return null;
  }
}

// A layout change is announced as a change of its graph, so the view reloads the graph together with its layout.
function announce(session: ProjectSession, rel: string): void {
  const graph = rel.endsWith(LAYOUT_SUFFIX) ? `${rel.slice(0, -LAYOUT_SUFFIX.length)}${GRAPH_SUFFIX}` : rel;
  for (const listener of session.listeners) listener(graph);
}

function checkChanged(session: ProjectSession, rel: string): void {
  const text = readText(session.dir, rel);
  const known = session.knownText.get(rel) ?? null;
  const graphRel = rel.endsWith(LAYOUT_SUFFIX) ? `${rel.slice(0, -LAYOUT_SUFFIX.length)}${GRAPH_SUFFIX}` : rel;
  const isGraphOrLayout = isGraphFile(path.basename(graphRel));
  if (text === null) {
    if (!session.knownText.has(rel) || known === null) return;
    session.knownText.delete(rel);
    if (isGraphOrLayout && isGraphFile(path.basename(rel))) {
      emitGraphSnapshot(session, {
        type: 'graph.deleted',
        path: graphRel,
        graphs: listGraphFiles(session.dir),
        interfaces: listInterfaces(session.dir),
      });
    }
    announce(session, rel);
    return;
  }
  session.knownText.set(rel, text);
  if (text !== known) {
    if (isGraphOrLayout) {
      try {
        const document = readGraph(graphRel, session.dir);
        const layout = readLayout(graphRel, session.dir);
        emitGraphSnapshot(session, {
          type: 'graph.updated',
          path: graphRel,
          document,
          layout,
          graphs: listGraphFiles(session.dir),
          interfaces: listInterfaces(session.dir),
        });
      } catch {
        // Ignore transient external write; fall through to announce name-only change.
      }
    }
    announce(session, rel);
  }
}

function isKindPath(rel: string): boolean {
  return rel === 'kinds' || rel.startsWith('kinds/');
}

function startWatching(session: ProjectSession): void {
  stopWatching(session);
  for (const rel of walkJsonFiles(session.dir)) session.knownText.set(rel, readText(session.dir, rel));
  let kindsDirty = false;
  const onEvent = (_event: string, filename: string | Buffer | null) => {
    if (!filename) return;
    const rel = filename.toString().split(path.sep).join('/');
    if (isKindPath(rel)) {
      if (rel === 'kinds' || !path.basename(rel).includes('.') || KIND_FILE_NAME.test(rel)) {
        kindsDirty = true;
      } else {
        return;
      }
    } else if (JSON_NAME.test(rel)) {
      session.pendingChanges.add(rel);
    } else {
      return;
    }
    if (session.watchTimer) clearTimeout(session.watchTimer);
    session.watchTimer = setTimeout(() => {
      session.watchTimer = null;
      for (const changed of session.pendingChanges) checkChanged(session, changed);
      session.pendingChanges.clear();
      if (kindsDirty) {
        kindsDirty = false;
        void Promise.resolve(kindsChangeHandler?.(session.dir))
          .catch(() => undefined)
          .then(() => announceProjectChange('__kinds__', session.dir));
      }
    }, 150);
  };
  try {
    // Recursive watching needs Windows or macOS; elsewhere only the top level is watched.
    session.watcher = fs.watch(session.dir, { recursive: true }, onEvent);
  } catch {
    try {
      session.watcher = fs.watch(session.dir, onEvent);
    } catch {
      session.watcher = null;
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
  // WinForms opens the picker without an owner and Windows may place it behind the browser. A short-lived helper
  // thread finds the visible dialog window of this process and makes it topmost + foreground until the user sees it.
  const helper = [
    'using System;',
    'using System.Text;',
    'using System.Threading;',
    'using System.Runtime.InteropServices;',
    'public static class WorkGraphPickerWindow {',
    '  public delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lparam);',
    '  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc proc, IntPtr lparam);',
    '  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);',
    '  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);',
    '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);',
    '  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);',
    '  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);',
    '  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hwnd);',
    '  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int command);',
    '  static IntPtr Find(int pid) {',
    '    IntPtr found = IntPtr.Zero;',
    '    EnumWindows((hwnd, lparam) => {',
    '      uint owner;',
    '      GetWindowThreadProcessId(hwnd, out owner);',
    '      if (owner == (uint)pid && IsWindowVisible(hwnd)) {',
    '        var title = new StringBuilder(256);',
    '        GetWindowText(hwnd, title, title.Capacity);',
    '        if (title.Length > 0) { found = hwnd; return false; }',
    '      }',
    '      return true;',
    '    }, IntPtr.Zero);',
    '    return found;',
    '  }',
    '  public static void KeepOnTop(int pid, int durationMs) {',
    '    var thread = new Thread(() => {',
    '      var deadline = Environment.TickCount + durationMs;',
    '      while (Environment.TickCount < deadline) {',
    '        IntPtr hwnd = Find(pid);',
    '        if (hwnd != IntPtr.Zero) {',
    '          // Keep reasserting topmost/foreground while the common dialog finishes initialising; a single early call can be lost.',
    '          for (int i = 0; i < 10; i++) {',
    '            ShowWindow(hwnd, 5);',
    '            SetWindowPos(hwnd, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040);',
    '            BringWindowToTop(hwnd);',
    '            SetForegroundWindow(hwnd);',
    '            Thread.Sleep(200);',
    '          }',
    '          return;',
    '        }',
    '        Thread.Sleep(100);',
    '      }',
    '    });',
    '    thread.IsBackground = true;',
    '    thread.Start();',
    '  }',
    '}',
  ].join('\n');
  const helperBase64 = Buffer.from(helper, 'utf8').toString('base64');
  const script = [
    'Add-Type -AssemblyName System.Windows.Forms | Out-Null',
    'Add-Type -AssemblyName System.Drawing | Out-Null',
    `Add-Type -TypeDefinition ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${helperBase64}')))`,
    '[WorkGraphPickerWindow]::KeepOnTop([System.Diagnostics.Process]::GetCurrentProcess().Id, 8000) | Out-Null',
    // A hidden topmost owner keeps the native picker above the browser. Without an owner the dialog can open
    // behind the browser window, where it is effectively invisible while the pick request waits.
    '$owner = New-Object System.Windows.Forms.Form',
    "$owner.StartPosition = 'Manual'",
    '$owner.Location = New-Object System.Drawing.Point(-32000, -32000)',
    '$owner.Size = New-Object System.Drawing.Size(1, 1)',
    '$owner.ShowInTaskbar = $false',
    '$owner.TopMost = $true',
    '$owner.Show() | Out-Null',
    '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog',
    "$dialog.Description = '选择 work-graph 项目文件夹'",
    '$dialog.ShowNewFolderButton = $true',
    '$result = $dialog.ShowDialog($owner)',
    "$selected = if ($result -eq [System.Windows.Forms.DialogResult]::OK) { $dialog.SelectedPath } else { '' }",
    '$owner.Close()',
    '[Console]::Out.Write($selected)',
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
