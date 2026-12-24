import { Fault } from '../engine';

export const DEFAULT_LEASE_TTL_MS = 25_000;

export interface LeaseHolder {
  clientId: string;
  label: string;
  acquiredAt: number;
  expiresAt: number;
}

export interface LeaseSnapshot {
  holder: LeaseHolder | null;
}

export type LeaseEvent = { type: 'lease.changed'; snapshot: LeaseSnapshot };

export type LeaseListener = (event: LeaseEvent) => void;

export interface LeaseManagerOptions {
  leaseTtlMs?: number;
  now?: () => number;
}

function cleanLabel(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim();
  return trimmed ? trimmed.slice(0, 80) : fallback;
}

// Active single-writer lease per project. One client holds edit+run control at a time via heartbeats;
// other clients view in live read-only mode until the active host releases or expires.
export class ProjectLeaseManager {
  private readonly leaseTtlMs: number;
  private readonly now: () => number;
  private holder: LeaseHolder | null = null;
  private readonly listeners = new Set<LeaseListener>();

  constructor(options: LeaseManagerOptions = {}) {
    this.leaseTtlMs = options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  private cloneSnapshot(): LeaseSnapshot {
    return {
      holder: this.holder ? { ...this.holder } : null,
    };
  }

  private emit(event: LeaseEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
        // A broken SSE listener must not break lease transitions.
      }
    }
  }

  private prune(): boolean {
    const t = this.now();
    if (this.holder && this.holder.expiresAt <= t) {
      this.holder = null;
      return true;
    }
    return false;
  }

  snapshot(): LeaseSnapshot {
    const changed = this.prune();
    const snap = this.cloneSnapshot();
    if (changed) this.emit({ type: 'lease.changed', snapshot: snap });
    return snap;
  }

  acquire(rawClientId: string, rawLabel?: string): { granted: boolean; snapshot: LeaseSnapshot } {
    const clientId = rawClientId.trim();
    if (!clientId) throw new Fault('lease.invalid', '缺少 clientId');
    const changed = this.prune();
    const t = this.now();
    const label = cleanLabel(rawLabel, clientId);

    if (!this.holder || this.holder.clientId === clientId) {
      const sameHolder = this.holder?.clientId === clientId;
      this.holder = {
        clientId,
        label,
        acquiredAt: sameHolder ? this.holder!.acquiredAt : t,
        expiresAt: t + this.leaseTtlMs,
      };
      const snap = this.cloneSnapshot();
      if (!sameHolder || changed) this.emit({ type: 'lease.changed', snapshot: snap });
      return { granted: true, snapshot: snap };
    }

    const snap = this.cloneSnapshot();
    if (changed) this.emit({ type: 'lease.changed', snapshot: snap });
    return { granted: false, snapshot: snap };
  }

  heartbeat(rawClientId: string, rawLabel?: string): { ok: boolean; snapshot: LeaseSnapshot } {
    const clientId = rawClientId.trim();
    if (!clientId) throw new Fault('lease.invalid', '缺少 clientId');
    const changed = this.prune();
    const t = this.now();
    if (this.holder?.clientId === clientId) {
      this.holder = {
        ...this.holder,
        ...(rawLabel?.trim() ? { label: cleanLabel(rawLabel, this.holder.label) } : {}),
        expiresAt: t + this.leaseTtlMs,
      };
      const snap = this.cloneSnapshot();
      if (changed) this.emit({ type: 'lease.changed', snapshot: snap });
      return { ok: true, snapshot: snap };
    }
    const snap = this.cloneSnapshot();
    if (changed) this.emit({ type: 'lease.changed', snapshot: snap });
    return { ok: false, snapshot: snap };
  }

  release(rawClientId: string): LeaseSnapshot {
    const clientId = rawClientId.trim();
    if (!clientId) return this.snapshot();
    let changed = this.prune();
    if (this.holder?.clientId === clientId) {
      this.holder = null;
      changed = true;
    }
    const snap = this.cloneSnapshot();
    if (changed) this.emit({ type: 'lease.changed', snapshot: snap });
    return snap;
  }

  assertCanWrite(clientId?: string): void {
    const changed = this.prune();
    if (changed) this.emit({ type: 'lease.changed', snapshot: this.cloneSnapshot() });
    if (!this.holder) return;
    if (!clientId || clientId.trim() !== this.holder.clientId) {
      throw new Fault('project.locked', `项目正由 ${this.holder.label} 操作中，当前为只读模式`);
    }
  }

  subscribe(listener: LeaseListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  dispose(): void {
    this.listeners.clear();
    this.holder = null;
  }
}
