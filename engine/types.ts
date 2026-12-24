import type { ExecutionIsolation } from './isolation';
import type { KindSpec } from './registry';

export type PortType = 'number' | 'matrix' | 'text' | 'any';

export type Matrix = number[][];

export type Value = number | string | Matrix;

export interface NodeRecord {
  id: string;
  type?: string;
  // Canvas position: view state. It is kept in the layout file, not in the graph file.
  position?: { x: number; y: number };
  data?: Record<string, unknown>;
}

export interface EdgeRecord {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}

export interface GraphRecord {
  nodes: NodeRecord[];
  edges: EdgeRecord[];
}

// A node, addressed by the block path it sits in and its id.
export interface Ref {
  path: string[];
  nodeId: string;
}

// The key of a node in run results: its ids from the top graph down, joined with '/'.
export function keyOf(path: readonly string[], nodeId: string): string {
  return [...path, nodeId].join('/');
}

export interface FaultInfo {
  code: string;
  message: string;
  line?: number;
}

// An error with a code from the protocol. Anything else thrown while computing is reported as compute.failed.
export class Fault extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly line?: number,
  ) {
    super(message);
  }
}

// waiting: an input has no value yet. blocked: an upstream node failed or is blocked.
export type NodeState = 'waiting' | 'done' | 'failed' | 'blocked';

export interface Result {
  state: NodeState;
  ref: Ref;
  value?: Value;
  error?: FaultInfo;
  // On failed and blocked results: the failed node where the chain began.
  rootCause?: Ref;
  // On blocked results: the immediate upstream node that is failed or blocked.
  blockedBy?: Ref;
  // On failed results: the values the node received.
  inputs?: Value[];
  start: number;
  end: number;
  // Real time the node's own computation took, in milliseconds, measured with a monotonic clock. Present only when the
  // node actually ran; a result reused from an earlier run keeps the time that computation took. `start` and `end` are
  // positions on the run timeline (delays included), not measured time.
  elapsedMs?: number;
}

export interface RunReport {
  // Node results by key, e.g. "c1/f" for node f inside block c1.
  nodes: Record<string, Result>;
  // Output port results by "nodeKey:portKey", e.g. "c1:out1".
  ports: Record<string, Result>;
  // Set when an active exit node completes and requests ending Run mode.
  exitRequested?: boolean;
}

// What the engine may read outside the graph. The server provides it from the project folder.
export interface Host {
  // The node kinds the project may use: the system kinds plus its use case's kinds.
  readonly kinds: readonly KindSpec[];
  readModule(path: string): unknown;
  readWeights(file: string): Record<string, unknown>;
}

export type RunMode = 'play' | 'test';

// Triggers a single downstream run from `nodeId`, carrying an optional input payload for trigger kinds.
export interface RunTrigger {
  nodeId: string;
  payload?: Value;
}

export interface ConnectorRetry {
  maxAttempts: number;
  backoffMs: number;
}

// What a connector node asks a runtime to execute. The engine does not know drivers or transports; it only passes
// validated configuration and input values through the context.
export interface ConnectorRequest {
  kind: string;
  driver: string;
  operation?: string;
  data: Record<string, unknown>;
  inputs: Value[];
  timeoutMs: number;
  signal?: AbortSignal;
  retry?: ConnectorRetry;
  idempotency?: 'none' | 'key' | 'natural';
  secretRefs?: string[];
}

export interface ConnectorRuntime {
  run(request: ConnectorRequest): Promise<Value>;
}

// Hooks a run controller can attach to an evaluation. The engine calls beforeNode before each node starts and
// afterNode once its result is recorded. Throwing from beforeNode aborts the run.
export interface RunControl {
  readonly signal: AbortSignal;
  beforeNode?(id: string, path: readonly string[]): Promise<void> | void;
  afterNode?(id: string, path: readonly string[]): Promise<void> | void;
  onNode?(key: string, result: Result): void;
  onPort?(key: string, result: Result): void;
}

export interface Context {
  host: Host;
  control?: RunControl;
  connector?: ConnectorRuntime;
  isolation?: ExecutionIsolation;
  runExec(code: string, inputs: Value[], timeoutMs: number): Promise<Value>;
  runConnector(request: ConnectorRequest): Promise<Value>;
}

export function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
