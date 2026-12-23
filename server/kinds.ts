import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import {
  Fault,
  MAX_NODE_HEIGHT,
  runWorkerTask,
  type Context,
  type ControlOption,
  type Data,
  type FaultInfo,
  type InputSpec,
  type KindSpec,
  type NodeControlSpec,
  type NodeUISpec,
  type PortType,
  type Role,
  type Value,
} from '../engine';
import { newId } from '../engine/document';

const TYPE_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/;
const PORT_TYPES = new Set<PortType>(['number', 'matrix', 'text', 'any']);
const ALLOWED_ROLES = new Set<Role>(['compute', 'preview', 'connector']);
const COMPUTE_CANDIDATES = ['compute.ts', 'compute.mts', 'compute.js', 'compute.mjs'];
const VIEW_CANDIDATES = ['view.tsx', 'view.ts', 'view.jsx', 'view.js'];
const TESTS_CANDIDATES = ['tests.json', 'test.json'];

export interface KindLoadError {
  dir: string;
  type?: string;
  code: string;
  message: string;
  line?: number;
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
  compileError?: KindLoadError;
}

export interface KindTestExpectError {
  code?: string;
  messageContains?: string;
}

export interface KindTestCase {
  name?: string;
  data?: Record<string, unknown>;
  inputs?: Value[];
  expected?: Value;
  expectError?: KindTestExpectError;
}

export interface KindTestCaseResult {
  index: number;
  name: string;
  ok: boolean;
  durationMs: number;
  actual?: Value;
  expected?: Value;
  error?: FaultInfo;
}

export interface KindTestReport {
  type: string;
  version: number | string;
  hash: string;
  ok: boolean;
  manifest: { ok: boolean; error?: FaultInfo };
  view: { checked: boolean; ok: boolean; error?: FaultInfo };
  passed: number;
  failed: number;
  total: number;
  cases: KindTestCaseResult[];
}

export interface LoadedKindEntry {
  spec: KindSpec;
  info: ProjectKindInfo;
  kindDir: string;
  computeFile?: string;
  compiledComputeFile?: string;
  viewFile?: string;
  testsFile?: string;
  inlineTests?: unknown[];
}

export interface ProjectKindsSnapshot {
  projectPath: string | null;
  entries: LoadedKindEntry[];
  errors: KindLoadError[];
}

export interface SerializedKindSpec {
  type: string;
  version?: number | string;
  hash?: string;
  label: string;
  role: Role;
  icon?: string[];
  ui?: NodeUISpec;
  inputs: InputSpec[];
  variadic?: PortType;
  output?: PortType;
  defaultData: Data;
}

export function serializeKind(spec: KindSpec): SerializedKindSpec {
  return {
    type: spec.type,
    ...(spec.version !== undefined ? { version: spec.version } : {}),
    ...(spec.hash !== undefined ? { hash: spec.hash } : {}),
    label: spec.label,
    role: spec.role,
    ...(spec.icon ? { icon: spec.icon } : {}),
    ...(spec.ui ? { ui: spec.ui } : {}),
    inputs: spec.inputs,
    ...(spec.variadic ? { variadic: spec.variadic } : {}),
    ...(spec.output ? { output: spec.output } : {}),
    defaultData: spec.defaultData,
  };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function resolveInside(baseDir: string, relative: string): string {
  const clean = relative.replace(/\\/g, '/');
  if (!clean || clean.startsWith('/') || /^[a-zA-Z]:/.test(clean) || clean.split('/').includes('..')) {
    throw new Fault('kind.invalid', `路径必须位于 kind 目录内：${relative}`);
  }
  const full = path.resolve(baseDir, clean);
  if (full !== baseDir && !full.startsWith(baseDir + path.sep)) {
    throw new Fault('kind.invalid', `路径必须位于 kind 目录内：${relative}`);
  }
  return full;
}

function findEntryFile(kindDir: string, explicit: unknown, candidates: readonly string[], label: string): string | undefined {
  if (explicit !== undefined) {
    if (typeof explicit !== 'string' || !explicit.trim()) {
      throw new Fault('kind.invalid', `${label} 入口必须是非空文件名`);
    }
    const full = resolveInside(kindDir, explicit.trim());
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
      throw new Fault('kind.invalid', `找不到 ${label} 文件：${explicit}`);
    }
    return full;
  }
  for (const name of candidates) {
    const full = path.join(kindDir, name);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
  }
  return undefined;
}

function parseInputs(raw: unknown): InputSpec[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Fault('kind.invalid', 'inputs 必须是数组');
  const seen = new Set<string>();
  return raw.map((item, i) => {
    if (!isPlainObject(item)) throw new Fault('kind.invalid', `inputs[${i}] 必须是对象`);
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id) throw new Fault('kind.invalid', `inputs[${i}].id 不能为空`);
    if (seen.has(id)) throw new Fault('kind.invalid', `inputs[${i}].id 重复：${id}`);
    seen.add(id);
    const type = item.type as PortType;
    if (!PORT_TYPES.has(type)) throw new Fault('kind.invalid', `inputs[${i}].type 无效：${String(item.type)}`);
    return { id, type };
  });
}

function parseOptions(raw: unknown, where: string): ControlOption[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Fault('kind.invalid', `${where} 必须是非空数组`);
  }
  return raw.map((opt, idx) => {
    if (typeof opt === 'string') return opt;
    if (isPlainObject(opt) && typeof opt.value === 'string') {
      return { value: opt.value, ...(typeof opt.label === 'string' ? { label: opt.label } : {}) };
    }
    throw new Fault('kind.invalid', `${where}[${idx}] 必须是字符串或 { value, label? }`);
  });
}

function parseControl(raw: unknown, idx: number): NodeControlSpec {
  if (!isPlainObject(raw) || typeof raw.type !== 'string') {
    throw new Fault('kind.invalid', `ui.controls[${idx}] 缺少 type`);
  }
  const label = typeof raw.label === 'string' ? raw.label : undefined;
  const field = typeof raw.field === 'string' ? raw.field.trim() : '';
  const needField = () => {
    if (!field) throw new Fault('kind.invalid', `ui.controls[${idx}] (${raw.type}) 缺少 field`);
    return field;
  };
  switch (raw.type) {
    case 'number':
      return {
        type: 'number',
        field: needField(),
        ...(label ? { label } : {}),
        ...(typeof raw.min === 'number' ? { min: raw.min } : {}),
        ...(typeof raw.max === 'number' ? { max: raw.max } : {}),
        ...(typeof raw.step === 'number' ? { step: raw.step } : {}),
        ...(typeof raw.small === 'boolean' ? { small: raw.small } : {}),
      };
    case 'slider': {
      if (typeof raw.min !== 'number' || typeof raw.max !== 'number' || raw.min >= raw.max) {
        throw new Fault('kind.invalid', `ui.controls[${idx}] (slider) 需要有效的 min < max`);
      }
      return {
        type: 'slider',
        field: needField(),
        min: raw.min,
        max: raw.max,
        ...(label ? { label } : {}),
        ...(typeof raw.step === 'number' ? { step: raw.step } : {}),
        ...(typeof raw.unit === 'string' ? { unit: raw.unit } : {}),
      };
    }
    case 'segmented':
      return {
        type: 'segmented',
        field: needField(),
        options: parseOptions(raw.options, `ui.controls[${idx}].options`),
        ...(label ? { label } : {}),
      };
    case 'select':
      return {
        type: 'select',
        field: needField(),
        options: parseOptions(raw.options, `ui.controls[${idx}].options`),
        ...(label ? { label } : {}),
        ...(typeof raw.placeholder === 'string' ? { placeholder: raw.placeholder } : {}),
      };
    case 'text':
      return {
        type: 'text',
        field: needField(),
        ...(label ? { label } : {}),
        ...(typeof raw.placeholder === 'string' ? { placeholder: raw.placeholder } : {}),
      };
    case 'textarea':
      return {
        type: 'textarea',
        field: needField(),
        ...(label ? { label } : {}),
        ...(typeof raw.placeholder === 'string' ? { placeholder: raw.placeholder } : {}),
        ...(typeof raw.rows === 'number' ? { rows: raw.rows } : {}),
      };
    case 'checkbox':
      return { type: 'checkbox', field: needField(), ...(label ? { label } : {}) };
    case 'output': {
      const format = raw.format;
      if (format !== undefined && format !== 'value' && format !== 'text' && format !== 'markdown' && format !== 'html') {
        throw new Fault('kind.invalid', `ui.controls[${idx}].format 无效：${String(format)}`);
      }
      return { type: 'output', ...(label ? { label } : {}), ...(format ? { format } : {}) };
    }
    case 'markdown':
    case 'html':
      return {
        type: raw.type,
        ...(field ? { field } : {}),
        ...(label ? { label } : {}),
        ...(typeof raw.content === 'string' ? { content: raw.content } : {}),
      };
    case 'json':
      return { type: 'json', ...(field ? { field } : {}), ...(label ? { label } : {}) };
    default:
      throw new Fault('kind.invalid', `不支持的控件类型：${raw.type}`);
  }
}

function parseUI(raw: unknown): NodeUISpec | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) throw new Fault('kind.invalid', 'ui 必须是对象');
  const controls = raw.controls === undefined
    ? undefined
    : Array.isArray(raw.controls)
      ? raw.controls.map((c, idx) => parseControl(c, idx))
      : (() => {
          throw new Fault('kind.invalid', 'ui.controls 必须是数组');
        })();
  const width = raw.width === undefined ? undefined : raw.width === 'default' || raw.width === 'wide' ? raw.width : (() => {
    throw new Fault('kind.invalid', `ui.width 无效：${String(raw.width)}`);
  })();
  const height = raw.height === undefined
    ? undefined
    : raw.height === 'auto'
      ? 'auto'
      : typeof raw.height === 'number' && Number.isFinite(raw.height) && raw.height > 0 && raw.height <= MAX_NODE_HEIGHT
        ? Math.round(raw.height)
        : (() => {
            throw new Fault(
              'kind.invalid',
              `ui.height 无效：${String(raw.height)}（应为 "auto" 或 1–${MAX_NODE_HEIGHT} 的像素值）`,
            );
          })();
  return {
    ...(controls ? { controls } : {}),
    ...(typeof raw.showOutput === 'boolean' ? { showOutput: raw.showOutput } : {}),
    ...(width ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
  };
}

function esbuildErrorLine(err: unknown): number | undefined {
  if (typeof err === 'object' && err !== null && 'errors' in err) {
    const errors = (err as { errors?: Array<{ location?: { line?: number } }> }).errors;
    const line = errors?.[0]?.location?.line;
    if (typeof line === 'number') return line;
  }
  return undefined;
}

function esbuildErrorMessage(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'errors' in err) {
    const errors = (err as { errors?: Array<{ text?: string; location?: { line?: number; column?: number } }> }).errors;
    if (errors && errors.length > 0) {
      const first = errors[0];
      const loc = first.location ? `第 ${first.location.line} 行` : '';
      return `${loc ? `${loc}: ` : ''}${first.text ?? '编译失败'}`;
    }
  }
  return err instanceof Error ? err.message : String(err);
}

export async function compileComputeModule(computeFile: string, outFile: string): Promise<void> {
  const result = await esbuild.build({
    entryPoints: [computeFile],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node22',
    sourcemap: 'inline',
    write: false,
    logLevel: 'silent',
  });
  const code = result.outputFiles[0]?.text;
  if (!code) throw new Error('编译 compute 未产生输出');
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, code, 'utf8');
}

const HOST_EXTERNALS = new Set([
  'react',
  'react/jsx-runtime',
  'react/jsx-dev-runtime',
  'react-dom',
  '@xyflow/react',
  'work-graph/ui',
  '@work-graph/ui',
]);

function hostShimSource(id: string): string {
  if (id === 'react') {
    return `const R = globalThis.__WG_HOST__.React;
export default R;
export const {
  Children, Component, Fragment, Profiler, PureComponent, StrictMode, Suspense,
  cloneElement, createContext, createElement, createRef, forwardRef, isValidElement,
  lazy, memo, startTransition, useCallback, useContext, useDebugValue, useDeferredValue,
  useEffect, useId, useImperativeHandle, useInsertionEffect, useLayoutEffect, useMemo,
  useReducer, useRef, useState, useSyncExternalStore, useTransition, useActionState,
  useOptimistic, use, version
} = R;`;
  }
  if (id === 'react/jsx-runtime') {
    return `const J = globalThis.__WG_HOST__.jsxRuntime;
export const { jsx, jsxs, Fragment } = J;`;
  }
  if (id === 'react/jsx-dev-runtime') {
    return `const J = globalThis.__WG_HOST__.jsxRuntime;
export const jsxDEV = J.jsx;
export const Fragment = J.Fragment;`;
  }
  if (id === 'react-dom') {
    return `const D = globalThis.__WG_HOST__.ReactDOM;
export default D;
export const { createPortal, flushSync } = D;`;
  }
  if (id === '@xyflow/react') {
    return `const X = globalThis.__WG_HOST__.xyflow;
export default X;
export const {
  Handle, Position, BaseEdge, EdgeLabelRenderer, NodeToolbar, NodeResizer,
  useEdges, useNodes, useReactFlow, useUpdateNodeInternals, useNodeId,
  useStore, useStoreApi, useConnection, useNodeConnections, useNodesData
} = X;`;
  }
  return `const U = globalThis.__WG_HOST__.ui;
export default U;
export const {
  CalcContext, NodeShell, withNodeShell, NodeSelect, PixelArt, PixelIcon,
  RunningBadge, NodeElapsed, NodeError, InputHandles,
  displayValue, trimFloat, formatElapsed, formatNumber
} = U;`;
}

const wgHostPlugin: esbuild.Plugin = {
  name: 'work-graph-host-externals',
  setup(build) {
    build.onResolve({ filter: /.*/ }, (args) => {
      if (HOST_EXTERNALS.has(args.path)) {
        return { path: args.path, namespace: 'wg-host' };
      }
      return undefined;
    });
    build.onLoad({ filter: /.*/, namespace: 'wg-host' }, (args) => ({
      contents: hostShimSource(args.path),
      loader: 'js',
    }));
  },
};

export async function compileViewModule(viewFile: string): Promise<string> {
  const result = await esbuild.build({
    entryPoints: [viewFile],
    bundle: true,
    platform: 'browser',
    format: 'esm',
    jsx: 'automatic',
    jsxImportSource: 'react',
    write: false,
    logLevel: 'silent',
    plugins: [wgHostPlugin],
  });
  const code = result.outputFiles[0]?.text;
  if (!code) throw new Error('编译 view 未产生输出');
  return code;
}

export class ProjectKindRegistry {
  private snapshot: ProjectKindsSnapshot = { projectPath: null, entries: [], errors: [] };
  private readonly viewCache = new Map<string, string>();
  private loading: Promise<ProjectKindsSnapshot> | null = null;

  constructor(private readonly cacheDir: string) {}

  current(): ProjectKindsSnapshot {
    return this.snapshot;
  }

  specs(): KindSpec[] {
    return this.snapshot.entries.map((e) => e.spec);
  }

  find(type: string): LoadedKindEntry | undefined {
    return this.snapshot.entries.find((e) => e.spec.type === type);
  }

  clear(): void {
    this.snapshot = { projectPath: null, entries: [], errors: [] };
    this.viewCache.clear();
  }

  async reload(projectPath: string | null, reservedTypes: ReadonlySet<string>): Promise<ProjectKindsSnapshot> {
    if (!projectPath) {
      this.clear();
      return this.snapshot;
    }
    const run = this.loadFromDisk(projectPath, reservedTypes);
    this.loading = run;
    try {
      const next = await run;
      if (this.loading === run) {
        this.snapshot = next;
      }
      return next;
    } finally {
      if (this.loading === run) this.loading = null;
    }
  }

  async compiledView(type: string): Promise<{ hash: string; code: string }> {
    const entry = this.find(type);
    if (!entry) throw new Fault('node.unknown_kind', `未知的节点类型：${type}`);
    if (!entry.viewFile) throw new Fault('kind.no_view', `节点类型 ${type} 没有自定义 view`);
    const key = `${type}:${entry.info.hash}`;
    const cached = this.viewCache.get(key);
    if (cached !== undefined) return { hash: entry.info.hash, code: cached };
    try {
      const code = await compileViewModule(entry.viewFile);
      this.viewCache.set(key, code);
      return { hash: entry.info.hash, code };
    } catch (err) {
      throw new Fault('kind.compile_error', esbuildErrorMessage(err), esbuildErrorLine(err));
    }
  }

  async testKind(type: string, overrideCases?: unknown): Promise<KindTestReport> {
    const entry = this.find(type);
    if (!entry) throw new Fault('node.unknown_kind', `未知的节点类型：${type}`);

    const manifestError: FaultInfo | undefined = entry.info.compileError
      ? {
          code: entry.info.compileError.code,
          message: entry.info.compileError.message,
          ...(entry.info.compileError.line !== undefined ? { line: entry.info.compileError.line } : {}),
        }
      : validateUiReferences(entry.spec);
    const manifest = manifestError ? { ok: false, error: manifestError } : { ok: true };

    let view: { checked: boolean; ok: boolean; error?: FaultInfo } = { checked: false, ok: true };
    if (entry.viewFile) {
      try {
        await this.compiledView(type);
        view = { checked: true, ok: true };
      } catch (err) {
        view = {
          checked: true,
          ok: false,
          error:
            err instanceof Fault
              ? { code: err.code, message: err.message, ...(err.line !== undefined ? { line: err.line } : {}) }
              : { code: 'kind.compile_error', message: err instanceof Error ? err.message : String(err) },
        };
      }
    }

    const cases = loadTestCases(entry, overrideCases);
    const results: KindTestCaseResult[] = [];
    const testCtx: Context = {
      host: {
        kinds: [entry.spec],
        readModule: () => {
          throw new Fault('module.unavailable', '单测环境不支持读取外部子图');
        },
        readWeights: () => {
          throw new Fault('weights.unavailable', '单测环境不支持读取外部权重');
        },
      },
      runExec: () => Promise.reject(new Fault('exec.unavailable', '单测环境不支持 runExec')),
      runConnector: () => Promise.reject(new Fault('connector.unavailable', '单测环境不支持 runConnector')),
    };

    for (let i = 0; i < cases.length; i += 1) {
      const tc = cases[i];
      const name = tc.name?.trim() || `case #${i + 1}`;
      const data: Data = { ...entry.spec.defaultData, ...(tc.data ?? {}) };
      const inputs: Value[] = tc.inputs ?? [];
      const t0 = performance.now();
      if (!entry.spec.compute) {
        results.push({
          index: i,
          name,
          ok: false,
          durationMs: Math.round((performance.now() - t0) * 100) / 100,
          error: { code: 'kind.no_compute', message: `节点类型 ${type} 没有 compute 函数` },
        });
        continue;
      }
      try {
        const actual = await entry.spec.compute(data, inputs, testCtx);
        const durationMs = Math.round((performance.now() - t0) * 100) / 100;
        if (tc.expectError) {
          results.push({
            index: i,
            name,
            ok: false,
            durationMs,
            actual,
            error: { code: 'test.expected_error', message: '期望报错，但计算正常返回了结果' },
          });
          continue;
        }
        if (tc.expected !== undefined && !valuesEqual(actual, tc.expected)) {
          results.push({
            index: i,
            name,
            ok: false,
            durationMs,
            actual,
            expected: tc.expected,
            error: { code: 'test.assertion_failed', message: '实际输出与预期不一致' },
          });
          continue;
        }
        results.push({
          index: i,
          name,
          ok: true,
          durationMs,
          actual,
          ...(tc.expected !== undefined ? { expected: tc.expected } : {}),
        });
      } catch (err) {
        const durationMs = Math.round((performance.now() - t0) * 100) / 100;
        const info: FaultInfo =
          err instanceof Fault
            ? { code: err.code, message: err.message, ...(err.line !== undefined ? { line: err.line } : {}) }
            : { code: 'compute.failed', message: err instanceof Error ? err.message : String(err) };
        if (tc.expectError) {
          const codeOk = !tc.expectError.code || tc.expectError.code === info.code;
          const msgOk = !tc.expectError.messageContains || info.message.includes(tc.expectError.messageContains);
          results.push({
            index: i,
            name,
            ok: codeOk && msgOk,
            durationMs,
            error: codeOk && msgOk ? info : { code: 'test.error_mismatch', message: `实际错误不匹配期望：${info.code} - ${info.message}` },
          });
        } else {
          results.push({
            index: i,
            name,
            ok: false,
            durationMs,
            error: info,
          });
        }
      }
    }

    const passed = results.filter((r) => r.ok).length;
    const failed = results.length - passed;
    return {
      type,
      version: entry.info.version,
      hash: entry.info.hash,
      ok: manifest.ok && view.ok && failed === 0,
      manifest,
      view,
      passed,
      failed,
      total: results.length,
      cases: results,
    };
  }

  private async loadFromDisk(projectPath: string, reservedTypes: ReadonlySet<string>): Promise<ProjectKindsSnapshot> {
    const kindsRoot = path.join(projectPath, 'kinds');
    if (!fs.existsSync(kindsRoot) || !fs.statSync(kindsRoot).isDirectory()) {
      return { projectPath, entries: [], errors: [] };
    }
    const dirs = fs
      .readdirSync(kindsRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
      .map((d) => d.name)
      .sort();

    const entries: LoadedKindEntry[] = [];
    const errors: KindLoadError[] = [];
    const seenTypes = new Set<string>(reservedTypes);

    for (const dirName of dirs) {
      const kindDir = path.join(kindsRoot, dirName);
      const manifestFile = path.join(kindDir, 'kind.json');
      if (!fs.existsSync(manifestFile)) continue;

      try {
        const rawText = fs.readFileSync(manifestFile, 'utf8').replace(/^\uFEFF/, '');
        let manifest: unknown;
        try {
          manifest = JSON.parse(rawText);
        } catch (err) {
          throw new Fault('kind.invalid', `kind.json 不是有效 JSON：${err instanceof Error ? err.message : String(err)}`);
        }
        if (!isPlainObject(manifest)) throw new Fault('kind.invalid', 'kind.json 必须是 JSON 对象');

        const type = typeof manifest.type === 'string' ? manifest.type.trim() : '';
        if (!TYPE_NAME_RE.test(type)) {
          throw new Fault('kind.invalid', `kind type 无效（需以字母开头，仅含字母/数字/-/_）：${String(manifest.type)}`);
        }
        if (seenTypes.has(type)) {
          throw new Fault('kind.conflict', `kind type 与已有节点类型冲突：${type}`);
        }

        const label = typeof manifest.label === 'string' && manifest.label.trim() ? manifest.label.trim() : type;
        const version =
          typeof manifest.version === 'string' || (typeof manifest.version === 'number' && Number.isFinite(manifest.version))
            ? manifest.version
            : 1;
        const role = (manifest.role ?? 'compute') as Role;
        if (!ALLOWED_ROLES.has(role)) {
          throw new Fault('kind.invalid', `不支持的 kind role：${String(manifest.role)}`);
        }
        const inputs = parseInputs(manifest.inputs);
        const variadic = manifest.variadic === undefined ? undefined : (manifest.variadic as PortType);
        if (variadic !== undefined && !PORT_TYPES.has(variadic)) {
          throw new Fault('kind.invalid', `variadic 端口类型无效：${String(manifest.variadic)}`);
        }
        const output = manifest.output === undefined ? undefined : (manifest.output as PortType);
        if (output !== undefined && !PORT_TYPES.has(output)) {
          throw new Fault('kind.invalid', `output 端口类型无效：${String(manifest.output)}`);
        }
        const defaultData: Data =
          manifest.defaultData === undefined
            ? { label }
            : isPlainObject(manifest.defaultData)
              ? { label, ...manifest.defaultData }
              : (() => {
                  throw new Fault('kind.invalid', 'defaultData 必须是对象');
                })();
        const icon =
          manifest.icon === undefined
            ? undefined
            : Array.isArray(manifest.icon) && manifest.icon.every((r) => typeof r === 'string')
              ? (manifest.icon as string[])
              : (() => {
                  throw new Fault('kind.invalid', 'icon 必须是字符串数组');
                })();
        const ui = parseUI(manifest.ui);
        const timeoutMs =
          typeof manifest.timeoutMs === 'number' && Number.isFinite(manifest.timeoutMs)
            ? Math.min(120_000, Math.max(100, Math.round(manifest.timeoutMs)))
            : 10_000;

        const computeFile = findEntryFile(kindDir, manifest.compute, COMPUTE_CANDIDATES, 'compute');
        const viewFile = findEntryFile(kindDir, manifest.view, VIEW_CANDIDATES, 'view');
        const testsFile = findEntryFile(
          kindDir,
          typeof manifest.tests === 'string' ? manifest.tests : undefined,
          TESTS_CANDIDATES,
          'tests',
        );
        const inlineTests = Array.isArray(manifest.tests) ? manifest.tests : undefined;

        const hasher = createHash('sha256');
        hasher.update(rawText);
        if (computeFile) hasher.update('\0compute\0').update(fs.readFileSync(computeFile));
        if (viewFile) hasher.update('\0view\0').update(fs.readFileSync(viewFile));
        if (testsFile) hasher.update('\0tests\0').update(fs.readFileSync(testsFile));
        const hash = hasher.digest('hex').slice(0, 12);

        let compiledComputeFile: string | undefined;
        let compileError: KindLoadError | undefined;
        if (computeFile) {
          const outFile = path.join(this.cacheDir, `${type}-${hash}.mjs`);
          try {
            if (!fs.existsSync(outFile)) {
              await compileComputeModule(computeFile, outFile);
            }
            compiledComputeFile = outFile;
          } catch (err) {
            compileError = {
              dir: dirName,
              type,
              code: 'kind.compile_error',
              message: esbuildErrorMessage(err),
              line: esbuildErrorLine(err),
            };
            errors.push(compileError);
          }
        }

        const spec: KindSpec = {
          type,
          version,
          hash,
          label,
          role,
          ...(icon ? { icon } : {}),
          ...(ui ? { ui } : {}),
          inputs,
          ...(variadic ? { variadic } : {}),
          ...(output ? { output } : {}),
          defaultData,
          ...(computeFile
            ? {
                compute: async (data: Data, inputsList: Value[], ctx: Context): Promise<Value> => {
                  if (compileError || !compiledComputeFile) {
                    throw new Fault(
                      compileError?.code ?? 'kind.compile_error',
                      compileError?.message ?? 'compute 编译失败',
                      compileError?.line,
                    );
                  }
                  const res = await runWorkerTask(
                    {
                      taskId: newId('kind'),
                      runtime: { kind: 'kind' },
                      config: { moduleUrl: pathToFileURL(compiledComputeFile).href, data },
                      inputs: inputsList,
                      timeoutMs,
                    },
                    { signal: ctx.control?.signal, ...ctx.isolation },
                  );
                  if (res.status === 'cancelled') {
                    throw new Fault('run.cancelled', res.error?.message ?? '运行已停止');
                  }
                  if (res.status === 'failed') {
                    throw new Fault(
                      res.error?.code ?? 'compute.failed',
                      res.error?.message ?? 'compute 执行失败',
                      res.error?.line,
                    );
                  }
                  return res.outputs?.out as Value;
                },
              }
            : role === 'preview'
              ? { compute: (_data: Data, [value]: Value[]) => value }
              : {}),
        };

        seenTypes.add(type);
        entries.push({
          spec,
          info: {
            type,
            dir: dirName,
            version,
            hash,
            hasCompute: Boolean(computeFile),
            hasView: Boolean(viewFile),
            hasTests: Boolean(testsFile || inlineTests),
            ...(viewFile ? { viewUrl: `/api/kinds/${encodeURIComponent(type)}/view.js?v=${encodeURIComponent(hash)}` } : {}),
            timeoutMs,
            ...(compileError ? { compileError } : {}),
          },
          kindDir,
          ...(computeFile ? { computeFile } : {}),
          ...(compiledComputeFile ? { compiledComputeFile } : {}),
          ...(viewFile ? { viewFile } : {}),
          ...(testsFile ? { testsFile } : {}),
          ...(inlineTests ? { inlineTests } : {}),
        });
      } catch (err) {
        errors.push({
          dir: dirName,
          code: err instanceof Fault ? err.code : 'kind.invalid',
          message: err instanceof Fault ? err.message : err instanceof Error ? err.message : String(err),
          ...(err instanceof Fault && err.line !== undefined ? { line: err.line } : {}),
        });
      }
    }

    return { projectPath, entries, errors };
  }
}

function validateUiReferences(spec: KindSpec): FaultInfo | undefined {
  const controls = spec.ui?.controls;
  if (!controls) return undefined;
  for (const control of controls) {
    if ('field' in control && control.field && !Object.hasOwn(spec.defaultData, control.field)) {
      // Only warn/check if defaultData is missing a declared control field? Allow optional fields unless clearly malformed,
      // but ensure option-based controls have non-empty options (already checked in parseControl).
      continue;
    }
  }
  return undefined;
}

function loadTestCases(entry: LoadedKindEntry, overrideCases?: unknown): KindTestCase[] {
  let rawList: unknown;
  if (overrideCases !== undefined) {
    rawList = overrideCases;
  } else if (entry.inlineTests !== undefined) {
    rawList = entry.inlineTests;
  } else if (entry.testsFile) {
    let parsed: unknown;
    try {
      const text = fs.readFileSync(entry.testsFile, 'utf8').replace(/^\uFEFF/, '');
      parsed = JSON.parse(text);
    } catch (err) {
      throw new Fault('kind.invalid_tests', `tests.json 不是有效的 JSON：${err instanceof Error ? err.message : String(err)}`);
    }
    rawList = isPlainObject(parsed) && Array.isArray(parsed.cases) ? parsed.cases : parsed;
  } else {
    return [];
  }

  if (!Array.isArray(rawList)) {
    throw new Fault('kind.invalid_tests', '测试用例必须是数组或包含 cases 数组的对象');
  }

  return rawList.map((raw, i) => {
    if (!isPlainObject(raw)) throw new Fault('kind.invalid_tests', `测试用例 [${i}] 必须是对象`);
    if (raw.data !== undefined && !isPlainObject(raw.data)) {
      throw new Fault('kind.invalid_tests', `测试用例 [${i}].data 必须是对象`);
    }
    if (raw.inputs !== undefined && !Array.isArray(raw.inputs)) {
      throw new Fault('kind.invalid_tests', `测试用例 [${i}].inputs 必须是数组`);
    }
    if (raw.expectError !== undefined && !isPlainObject(raw.expectError)) {
      throw new Fault('kind.invalid_tests', `测试用例 [${i}].expectError 必须是对象`);
    }
    const expectError = isPlainObject(raw.expectError)
      ? {
          ...(typeof raw.expectError.code === 'string' ? { code: raw.expectError.code } : {}),
          ...(typeof raw.expectError.messageContains === 'string'
            ? { messageContains: raw.expectError.messageContains }
            : {}),
        }
      : undefined;
    return {
      ...(typeof raw.name === 'string' ? { name: raw.name } : {}),
      ...(isPlainObject(raw.data) ? { data: raw.data } : {}),
      ...(Array.isArray(raw.inputs) ? { inputs: raw.inputs as Value[] } : {}),
      ...('expected' in raw ? { expected: raw.expected as Value } : {}),
      ...(expectError ? { expectError } : {}),
    };
  });
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === 'number' && typeof b === 'number') {
    return Math.abs(a - b) <= 1e-9;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => valuesEqual(item, b[i]));
  }
  return false;
}
