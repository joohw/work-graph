import { newId } from './document';
import { Fault } from './types';

export type FlowMode = 'value' | 'batch' | 'stream';

export type Overflow = 'block' | 'drop' | 'fail';

// A reference to a large value kept outside the flow envelope (object store, artifact directory, ...).
export interface ArtifactRef {
  kind: 'artifact';
  ref: string;
  type?: string;
  mediaType?: string;
  bytes?: number;
  summary?: string;
}

export interface FlowMeta {
  traceId: string;
  eventId?: string;
  ts?: number;
  partitionKey?: string;
  schemaVersion?: number;
}

export type FlowValue<T = unknown> = T | ArtifactRef;

export interface Flow<T = unknown> {
  value: FlowValue<T>;
  meta: FlowMeta;
}

export interface ChannelStats {
  capacity: number;
  size: number;
  peakSize: number;
  enqueued: number;
  dequeued: number;
  dropped: number;
  waitingToPush: number;
  closed: boolean;
  lastEventId?: string;
  lastTimestamp?: number;
  updatedAt: number;
}

export interface ChannelOptions<T = unknown> {
  capacity?: number;
  overflow?: Overflow;
  now?: () => number;
  onChange?: (stats: ChannelStats) => void;
}

export function isArtifact(value: unknown): value is ArtifactRef {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { kind?: unknown }).kind === 'artifact' &&
    typeof (value as { ref?: unknown }).ref === 'string'
  );
}

function invalid(message: string): Fault {
  return new Fault('flow.invalid', message);
}

export function artifactRef(ref: string, extra: Omit<ArtifactRef, 'kind' | 'ref'> = {}): ArtifactRef {
  if (typeof ref !== 'string' || ref.length === 0) throw invalid('artifact 引用不能为空');
  const out: ArtifactRef = { kind: 'artifact', ref, ...extra };
  checkArtifact(out);
  return out;
}

function checkArtifact(value: ArtifactRef): void {
  if (typeof value.ref !== 'string' || value.ref.length === 0) throw invalid('artifact 引用不能为空');
  if (value.type !== undefined && typeof value.type !== 'string') throw invalid('artifact.type 必须是字符串');
  if (value.mediaType !== undefined && typeof value.mediaType !== 'string') throw invalid('artifact.mediaType 必须是字符串');
  if (value.summary !== undefined && typeof value.summary !== 'string') throw invalid('artifact.summary 必须是字符串');
  if (value.bytes !== undefined && (!Number.isFinite(value.bytes) || value.bytes < 0)) {
    throw invalid('artifact.bytes 必须是非负有限数字');
  }
}

export function checkFlow<T>(flow: Flow<T>): Flow<T> {
  if (typeof flow !== 'object' || flow === null) throw invalid('flow 必须是对象');
  if (flow.value === undefined) throw invalid('flow.value 不能为空');
  if (typeof flow.value === 'function' || typeof flow.value === 'symbol') throw invalid('flow.value 不是可传递的值');
  if (isArtifact(flow.value)) checkArtifact(flow.value);
  const meta = flow.meta;
  if (typeof meta !== 'object' || meta === null) throw invalid('flow.meta 必须是对象');
  if (typeof meta.traceId !== 'string' || meta.traceId.length === 0) throw invalid('flow.meta.traceId 不能为空');
  if (meta.eventId !== undefined && typeof meta.eventId !== 'string') throw invalid('flow.meta.eventId 必须是字符串');
  if (meta.partitionKey !== undefined && typeof meta.partitionKey !== 'string') throw invalid('flow.meta.partitionKey 必须是字符串');
  if (meta.ts !== undefined && !Number.isFinite(meta.ts)) throw invalid('flow.meta.ts 必须是有限数字');
  if (meta.schemaVersion !== undefined && (!Number.isInteger(meta.schemaVersion) || meta.schemaVersion < 0)) {
    throw invalid('flow.meta.schemaVersion 必须是非负整数');
  }
  return flow;
}

export function flowOf<T>(value: FlowValue<T>, meta: FlowMeta): Flow<T> {
  return checkFlow({ value, meta: { ...meta } });
}

// Bounded, single-consumer flow channel for local batch/stream runs. It carries Flow envelopes in FIFO order, tracks
// channel statistics for the control plane, and applies an explicit overflow policy.
export class FlowChannel<T = unknown> {
  private readonly capacity: number;
  private readonly overflow: Overflow;
  private readonly now: () => number;
  private readonly onChange?: (stats: ChannelStats) => void;
  private readonly queue: Flow<T>[] = [];
  private itemWaiters: Array<() => void> = [];
  private spaceWaiters: Array<() => void> = [];
  private closed = false;
  private peakSize = 0;
  private enqueued = 0;
  private dequeued = 0;
  private dropped = 0;
  private lastEventId?: string;
  private lastTimestamp?: number;
  private updatedAt: number;

  constructor(options: ChannelOptions<T> = {}) {
    const capacity = options.capacity ?? 64;
    if (!Number.isInteger(capacity) || capacity < 1) throw invalid('capacity 必须是正整数');
    const overflow = options.overflow ?? 'block';
    if (overflow !== 'block' && overflow !== 'drop' && overflow !== 'fail') throw invalid('未知的溢出策略');
    this.capacity = capacity;
    this.overflow = overflow;
    this.now = options.now ?? (() => Date.now());
    this.onChange = options.onChange;
    this.updatedAt = this.now();
  }

  get size(): number {
    return this.queue.length;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  stats(): ChannelStats {
    return {
      capacity: this.capacity,
      size: this.queue.length,
      peakSize: this.peakSize,
      enqueued: this.enqueued,
      dequeued: this.dequeued,
      dropped: this.dropped,
      waitingToPush: this.spaceWaiters.length,
      closed: this.closed,
      ...(this.lastEventId !== undefined ? { lastEventId: this.lastEventId } : {}),
      ...(this.lastTimestamp !== undefined ? { lastTimestamp: this.lastTimestamp } : {}),
      updatedAt: this.updatedAt,
    };
  }

  // Tries to enqueue without waiting. Returns false when the channel is full and overflow is drop; throws on fail/full.
  tryPush(flow: Flow<T>): boolean {
    checkFlow(flow);
    if (this.closed) throw new Fault('flow.closed', '通道已关闭');
    if (this.queue.length >= this.capacity) {
      if (this.overflow === 'drop') {
        this.dropped += 1;
        this.changed();
        return false;
      }
      throw new Fault('flow.full', `通道已满（容量 ${this.capacity}）`);
    }
    this.enqueue(flow);
    return true;
  }

  // Enqueues a flow. With overflow=block it waits until space is available; with drop it returns false when full;
  // with fail it throws flow.full. Returns true when accepted.
  async push(flow: Flow<T>): Promise<boolean> {
    checkFlow(flow);
    for (;;) {
      if (this.closed) throw new Fault('flow.closed', '通道已关闭');
      if (this.queue.length < this.capacity) {
        this.enqueue(flow);
        return true;
      }
      if (this.overflow === 'fail') throw new Fault('flow.full', `通道已满（容量 ${this.capacity}）`);
      if (this.overflow === 'drop') {
        this.dropped += 1;
        this.changed();
        return false;
      }
      await new Promise<void>((resolve) => {
        this.spaceWaiters.push(resolve);
        this.changed(false);
      });
    }
  }

  // Takes the next flow; waits for one when empty. Returns undefined when the channel is closed and drained.
  async pull(): Promise<Flow<T> | undefined> {
    for (;;) {
      const item = this.queue.shift();
      if (item) {
        this.dequeued += 1;
        this.wakeOne(this.spaceWaiters);
        this.changed();
        return item;
      }
      if (this.closed) return undefined;
      await new Promise<void>((resolve) => {
        this.itemWaiters.push(resolve);
        this.changed(false);
      });
    }
  }

  // Removes and returns everything currently buffered, without waiting.
  drain(): Flow<T>[] {
    const items = this.queue.splice(0, this.queue.length);
    if (items.length > 0) {
      this.dequeued += items.length;
      this.wakeAll(this.spaceWaiters);
      this.changed();
    }
    return items;
  }

  // Stops accepting flows. Buffered flows remain available to pull/drain; pending waiting pulls resolve undefined.
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.wakeAll(this.itemWaiters);
    this.wakeAll(this.spaceWaiters);
    this.changed();
  }

  private enqueue(flow: Flow<T>): void {
    this.queue.push(flow);
    this.enqueued += 1;
    this.peakSize = Math.max(this.peakSize, this.queue.length);
    if (flow.meta.eventId !== undefined) this.lastEventId = flow.meta.eventId;
    this.lastTimestamp = flow.meta.ts ?? this.now();
    this.wakeOne(this.itemWaiters);
    this.changed();
  }

  private changed(touch = true): void {
    if (touch) this.updatedAt = this.now();
    if (!this.onChange) return;
    try {
      this.onChange(this.stats());
    } catch {
      // A metrics subscriber must not break the channel.
    }
  }

  private wakeOne(waiters: Array<() => void>): void {
    const resolve = waiters.shift();
    if (resolve) resolve();
  }

  private wakeAll(waiters: Array<() => void>): void {
    const pending = waiters.splice(0, waiters.length);
    for (const resolve of pending) resolve();
  }
}

// Minimal in-memory artifact store for tests and local runs. Values are kept as bytes under artifact://local/<id>.
export class MemoryArtifactStore {
  private readonly artifacts = new Map<string, Uint8Array>();

  async put(data: Uint8Array | string, extra: Omit<ArtifactRef, 'kind' | 'ref' | 'bytes'> = {}): Promise<ArtifactRef> {
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    if (!(bytes instanceof Uint8Array)) throw invalid('artifact 数据必须是字符串或 Uint8Array');
    const id = newId('art');
    const ref = artifactRef(`artifact://local/${id}`, { ...extra, bytes: bytes.length });
    this.artifacts.set(ref.ref, bytes.slice());
    return ref;
  }

  async get(ref: ArtifactRef | string): Promise<Uint8Array | undefined> {
    const key = typeof ref === 'string' ? ref : ref.ref;
    const bytes = this.artifacts.get(key);
    return bytes ? bytes.slice() : undefined;
  }

  async delete(ref: ArtifactRef | string): Promise<void> {
    this.artifacts.delete(typeof ref === 'string' ? ref : ref.ref);
  }
}
