import { newId } from './document';
import { Fault } from './types';

export type StateScope = 'run' | 'graph' | 'node';

export type StateValue = string | number | boolean | null | StateValue[] | { [key: string]: StateValue };

export interface StateEntry {
  value: StateValue;
  version: number;
  updatedAt: number;
}

export interface StateSnapshot {
  scope: StateScope;
  namespace: string;
  revision: number;
  updatedAt: number;
  entries: Record<string, StateEntry>;
}

export interface StateDump {
  namespaces: StateSnapshot[];
}

export interface StateLeaseRequest {
  scope: StateScope;
  namespace: string;
  // Keys this lease may touch. null/omitted means every key in the namespace.
  keys?: readonly string[] | null;
  ttlMs?: number;
  owner?: string;
}

export interface StateLease {
  id: string;
  scope: StateScope;
  namespace: string;
  keys: string[] | null;
  expiresAt: number;
  owner?: string;
}

export type StateOp =
  | { op: 'set'; key: string; value: StateValue; ifVersion?: number }
  | { op: 'delete'; key: string; ifVersion?: number }
  | { op: 'compareAndSet'; key: string; expect: StateValue | undefined; value: StateValue };

export interface StateCommit {
  revision: number;
}

export interface StateStore {
  lease(request: StateLeaseRequest): Promise<StateLease>;
  renew(leaseId: string, ttlMs?: number): Promise<StateLease>;
  revoke(leaseId: string): Promise<void>;
  read(leaseId: string, keys?: readonly string[]): Promise<Record<string, StateEntry | undefined>>;
  commit(leaseId: string, ops: readonly StateOp[]): Promise<StateCommit>;
  snapshot(scope: StateScope, namespace: string): Promise<StateSnapshot>;
  revision(scope: StateScope, namespace: string): Promise<number>;
}

export interface LocalStateStoreOptions {
  now?: () => number;
  initial?: StateDump;
  // Called after a commit succeeds. If it throws, the commit is rolled back and the fault propagates.
  persist?: (dump: StateDump) => Promise<void> | void;
}

const SCOPES: readonly StateScope[] = ['run', 'graph', 'node'];
const DEFAULT_TTL_MS = 60_000;
const SEP = '\u0000';

interface StoredLease extends StateLease {
  revoked: boolean;
}

interface NamespaceState {
  revision: number;
  updatedAt: number;
  entries: Map<string, StateEntry>;
}

function keyOf(scope: StateScope, namespace: string): string {
  return `${scope}${SEP}${namespace}`;
}

function invalid(message: string): Fault {
  return new Fault('state.invalid', message);
}

function checkScope(scope: unknown): StateScope {
  if (typeof scope === 'string' && (SCOPES as readonly string[]).includes(scope)) return scope as StateScope;
  throw invalid(`未知的状态作用域：${String(scope)}`);
}

function checkNamespace(namespace: unknown): string {
  if (typeof namespace !== 'string' || namespace.length === 0 || namespace.includes(SEP)) {
    throw invalid('状态命名空间不能为空');
  }
  return namespace;
}

function checkKey(key: unknown): string {
  if (typeof key !== 'string' || key.length === 0) throw invalid('状态 key 不能为空');
  return key;
}

// Validates and clones a JSON value. State is persisted/serialized, so undefined, NaN, Infinity, and functions are refused.
function checkValue(value: unknown, at = 'value'): StateValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw invalid(`${at} 必须是有限数字`);
    return value;
  }
  if (Array.isArray(value)) return value.map((item, i) => checkValue(item, `${at}[${i}]`));
  if (typeof value === 'object' && value !== null) {
    const proto = Object.getPrototypeOf(value) as object | null;
    if (proto !== Object.prototype && proto !== null) throw invalid(`${at} 必须是纯 JSON 对象`);
    const out: { [key: string]: StateValue } = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) out[key] = checkValue(item, `${at}.${key}`);
    return out;
  }
  throw invalid(`${at} 不是可序列化的状态值`);
}

function cloneValue<T>(value: T): T {
  return structuredClone(value);
}

function sameValue(a: StateValue | undefined | null, b: StateValue | undefined | null): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a === null || b === null) return a === b;
  if (typeof a !== typeof b) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => sameValue(item, b[i]));
  }
  if (typeof a === 'object' && typeof b === 'object') {
    const ak = Object.keys(a);
    const bk = Object.keys(b);
    if (ak.length !== bk.length) return false;
    return ak.every((key) => Object.prototype.hasOwnProperty.call(b, key) && sameValue(a[key], b[key]));
  }
  return a === b;
}

function cloneEntry(entry: StateEntry): StateEntry {
  return { value: cloneValue(entry.value), version: entry.version, updatedAt: entry.updatedAt };
}

function cloneSnapshot(snapshot: StateSnapshot): StateSnapshot {
  const entries: Record<string, StateEntry> = {};
  for (const [key, entry] of Object.entries(snapshot.entries)) entries[key] = cloneEntry(entry);
  return { ...snapshot, entries };
}

// Local state store with scoped leases, atomic stateOps, optimistic concurrency, and optional persistence.
// It is the in-process reference implementation; a database-backed StateStore can implement the same contract.
export class LocalStateStore implements StateStore {
  private readonly now: () => number;
  private readonly persist?: (dump: StateDump) => Promise<void> | void;
  private readonly namespaces = new Map<string, NamespaceState>();
  private readonly leases = new Map<string, StoredLease>();
  private lock: Promise<unknown> = Promise.resolve();

  constructor(options: LocalStateStoreOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.persist = options.persist;
    for (const snapshot of options.initial?.namespaces ?? []) {
      const scope = checkScope(snapshot.scope);
      const namespace = checkNamespace(snapshot.namespace);
      const entries = new Map<string, StateEntry>();
      for (const [key, raw] of Object.entries(snapshot.entries ?? {})) {
        const k = checkKey(key);
        if (!Number.isInteger(raw.version) || raw.version < 1) throw invalid(`状态版本无效：${key}`);
        entries.set(k, { value: checkValue(raw.value, `${key}.value`), version: raw.version, updatedAt: raw.updatedAt });
      }
      this.namespaces.set(keyOf(scope, namespace), {
        revision: snapshot.revision,
        updatedAt: snapshot.updatedAt,
        entries,
      });
    }
  }

  async lease(request: StateLeaseRequest): Promise<StateLease> {
    const scope = checkScope(request.scope);
    const namespace = checkNamespace(request.namespace);
    let keys: string[] | null = null;
    if (request.keys !== undefined && request.keys !== null) {
      keys = [...new Set(request.keys.map(checkKey))];
    }
    const ttl = request.ttlMs ?? DEFAULT_TTL_MS;
    if (!Number.isFinite(ttl) || ttl <= 0) throw invalid('租约时长必须是正数');
    const lease: StoredLease = {
      id: newId('lease'),
      scope,
      namespace,
      keys,
      expiresAt: this.now() + ttl,
      ...(request.owner !== undefined ? { owner: request.owner } : {}),
      revoked: false,
    };
    this.leases.set(lease.id, lease);
    return this.publicLease(lease);
  }

  async renew(leaseId: string, ttlMs = DEFAULT_TTL_MS): Promise<StateLease> {
    const lease = this.leaseOf(leaseId);
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw invalid('租约时长必须是正数');
    lease.expiresAt = this.now() + ttlMs;
    return this.publicLease(lease);
  }

  async revoke(leaseId: string): Promise<void> {
    this.leases.delete(checkLeaseId(leaseId));
  }

  async read(leaseId: string, keys?: readonly string[]): Promise<Record<string, StateEntry | undefined>> {
    const lease = this.leaseOf(leaseId);
    const ns = this.namespaces.get(keyOf(lease.scope, lease.namespace));
    const wanted = keys !== undefined ? keys.map(checkKey) : lease.keys;
    if (wanted !== null) {
      for (const key of wanted) this.assertAllowed(lease, key);
      const out: Record<string, StateEntry | undefined> = {};
      for (const key of wanted) {
        const entry = ns?.entries.get(key);
        out[key] = entry ? cloneEntry(entry) : undefined;
      }
      return out;
    }
    const out: Record<string, StateEntry | undefined> = {};
    for (const [key, entry] of ns?.entries ?? []) out[key] = cloneEntry(entry);
    return out;
  }

  async commit(leaseId: string, ops: readonly StateOp[]): Promise<StateCommit> {
    return this.exclusive(async () => {
      const lease = this.leaseOf(leaseId);
      const namespaceKey = keyOf(lease.scope, lease.namespace);
      const current = this.namespaces.get(namespaceKey);
      if (ops.length === 0) return { revision: current?.revision ?? 0 };

      // Validate every operation on a working copy first, so a later conflict leaves all earlier ops unapplied.
      const working = new Map<string, StateEntry>();
      for (const [key, entry] of current?.entries ?? []) working.set(key, cloneEntry(entry));
      for (const op of ops) {
        const key = checkKey(op.key);
        this.assertAllowed(lease, key);
        const existing = working.get(key);
        if (op.op === 'set') {
          if (op.ifVersion !== undefined && (existing?.version ?? 0) !== op.ifVersion) {
            throw new Fault('state.conflict', `状态版本冲突：${key}`);
          }
          const value = checkValue(op.value, `${key}.value`);
          working.set(key, { value, version: (existing?.version ?? 0) + 1, updatedAt: this.now() });
        } else if (op.op === 'delete') {
          if (op.ifVersion !== undefined && (existing?.version ?? 0) !== op.ifVersion) {
            throw new Fault('state.conflict', `状态版本冲突：${key}`);
          }
          working.delete(key);
        } else if (op.op === 'compareAndSet') {
          if (!sameValue(existing?.value, op.expect)) throw new Fault('state.conflict', `状态内容不匹配：${key}`);
          const value = checkValue(op.value, `${key}.value`);
          working.set(key, { value, version: (existing?.version ?? 0) + 1, updatedAt: this.now() });
        } else {
          throw invalid('未知的状态操作');
        }
      }

      const next: NamespaceState = {
        revision: (current?.revision ?? 0) + 1,
        updatedAt: this.now(),
        entries: working,
      };
      if (this.persist) {
        const dump = this.dump();
        dump.namespaces = dump.namespaces.filter(
          (s) => !(s.scope === lease.scope && s.namespace === lease.namespace),
        );
        dump.namespaces.push(this.snapshotOf(lease.scope, lease.namespace, next));
        await this.persist(dump);
      }
      this.namespaces.set(namespaceKey, next);
      return { revision: next.revision };
    });
  }

  async snapshot(scope: StateScope, namespace: string): Promise<StateSnapshot> {
    const s = checkScope(scope);
    const n = checkNamespace(namespace);
    return this.snapshotOf(s, n, this.namespaces.get(keyOf(s, n)));
  }

  async revision(scope: StateScope, namespace: string): Promise<number> {
    const s = checkScope(scope);
    const n = checkNamespace(namespace);
    return this.namespaces.get(keyOf(s, n))?.revision ?? 0;
  }

  private dump(): StateDump {
    const namespaces: StateSnapshot[] = [];
    for (const [key, ns] of this.namespaces) {
      const split = key.indexOf(SEP);
      const scope = key.slice(0, split) as StateScope;
      const namespace = key.slice(split + 1);
      namespaces.push(this.snapshotOf(scope, namespace, ns));
    }
    return { namespaces };
  }

  private snapshotOf(scope: StateScope, namespace: string, ns: NamespaceState | undefined): StateSnapshot {
    const entries: Record<string, StateEntry> = {};
    for (const [key, entry] of ns?.entries ?? []) entries[key] = cloneEntry(entry);
    return {
      scope,
      namespace,
      revision: ns?.revision ?? 0,
      updatedAt: ns?.updatedAt ?? 0,
      entries,
    };
  }

  private publicLease(lease: StoredLease): StateLease {
    const { revoked: _revoked, ...rest } = lease;
    return { ...rest, keys: rest.keys ? [...rest.keys] : null };
  }

  private leaseOf(leaseId: string): StoredLease {
    const id = checkLeaseId(leaseId);
    const lease = this.leases.get(id);
    if (!lease || lease.revoked) throw new Fault('state.lease_invalid', `租约无效：${id}`);
    if (this.now() > lease.expiresAt) {
      this.leases.delete(id);
      throw new Fault('state.lease_expired', `租约已过期：${id}`);
    }
    return lease;
  }

  private assertAllowed(lease: StateLease, key: string): void {
    if (lease.keys !== null && !lease.keys.includes(key)) {
      throw new Fault('state.lease_scope', `租约不能访问这个 key：${key}`);
    }
  }

  private exclusive<T>(task: () => Promise<T>): Promise<T> {
    const run = this.lock.then(task, task);
    this.lock = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }
}

function checkLeaseId(leaseId: unknown): string {
  if (typeof leaseId !== 'string' || leaseId.length === 0) throw new Fault('state.lease_invalid', '租约 id 无效');
  return leaseId;
}

export { cloneSnapshot, cloneEntry, sameValue };
