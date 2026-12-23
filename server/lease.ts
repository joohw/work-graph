import { Fault } from '../engine';

export const DEFAULT_LEASE_TTL_MS = 25_000;
export const DEFAULT_REQUEST_TTL_MS = 60_000;

export interface LeaseHolder {
  clientId: string;
  label: string;
  acquiredAt: number;
  expiresAt: number;
}

export interface EditRequest {
  clientId: string;
  label: string;
  requestedAt: number;
  expiresAt: number;
}

export interface LeaseSnapshot {
  holder: LeaseHolder | null;
  pendingRequest: EditRequest | null;
}

export type LeaseEvent =
  | { type: 'lease.changed'; snapshot: LeaseSnapshot }
  | { type: 'lease.requested'; snapshot: LeaseSnapshot }
  | { type: 'lease.rejected'; targetClientId: string; snapshot: LeaseSnapshot };

export type LeaseListener = (event: LeaseEvent) => void;

export interface LeaseManagerOptions {
  leaseTtlMs?: number;
  requestTtlMs?: number;
  now?: () => number;
}

function cleanLabel(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim();
  return trimmed ? trimmed.slice(0, 80) : fallback;
}

// Active single-writer lease per project. One client holds edit+run control at a time via heartbeats;
// other clients view in read-only mode and can request edit control, which the active host can accept or decline.
export class ProjectLeaseManager {
  private readonly leaseTtlMs: number;
  private readonly requestTtlMs: number;
  private readonly now: () => number;
  private holder: LeaseHolder | null = null;
  private pendingRequest: EditRequest | null = null;
  private readonly listeners = new Set<LeaseListener>();

  constructor(options: LeaseManagerOptions = {}) {
    this.leaseTtlMs = options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
    this.requestTtlMs = options.requestTtlMs ?? DEFAULT_REQUEST_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  private cloneSnapshot(): LeaseSnapshot {
    return {
      holder: this.holder ? { ...this.holder } : null,
      pendingRequest: this.pendingRequest ? { ...this.pendingRequest } : null,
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

  // Drops expired leases/requests. If the active holder expired while a request is still valid, promotes the requester.
  private prune(): boolean {
    const t = this.now();
    let changed = false;
    if (this.pendingRequest && this.pendingRequest.expiresAt <= t) {
      this.pendingRequest = null;
      changed = true;
    }
    if (this.holder && this.holder.expiresAt <= t) {
      if (this.pendingRequest) {
        this.holder = {
          clientId: this.pendingRequest.clientId,
          label: this.pendingRequest.label,
          acquiredAt: t,
          expiresAt: t + this.leaseTtlMs,
        };
        this.pendingRequest = null;
      } else {
        this.holder = null;
      }
      changed = true;
    }
    return changed;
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
      if (this.pendingRequest?.clientId === clientId) this.pendingRequest = null;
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
    const t = this.now();
    if (this.holder?.clientId === clientId) {
      if (this.pendingRequest) {
        this.holder = {
          clientId: this.pendingRequest.clientId,
          label: this.pendingRequest.label,
          acquiredAt: t,
          expiresAt: t + this.leaseTtlMs,
        };
        this.pendingRequest = null;
      } else {
        this.holder = null;
      }
      changed = true;
    } else if (this.pendingRequest?.clientId === clientId) {
      this.pendingRequest = null;
      changed = true;
    }
    const snap = this.cloneSnapshot();
    if (changed) this.emit({ type: 'lease.changed', snapshot: snap });
    return snap;
  }

  requestEdit(rawClientId: string, rawLabel?: string): { granted: boolean; snapshot: LeaseSnapshot } {
    const clientId = rawClientId.trim();
    if (!clientId) throw new Fault('lease.invalid', '缺少 clientId');
    this.prune();
    const t = this.now();
    const label = cleanLabel(rawLabel, clientId);

    if (!this.holder || this.holder.clientId === clientId) {
      return this.acquire(clientId, label);
    }

    this.pendingRequest = {
      clientId,
      label,
      requestedAt: t,
      expiresAt: t + this.requestTtlMs,
    };
    const snap = this.cloneSnapshot();
    this.emit({ type: 'lease.requested', snapshot: snap });
    return { granted: false, snapshot: snap };
  }

  respond(
    rawHolderId: string,
    rawRequesterId: string,
    accept: boolean,
  ): { ok: boolean; snapshot: LeaseSnapshot } {
    const holderId = rawHolderId.trim();
    const requesterId = rawRequesterId.trim();
    if (!holderId || !requesterId) throw new Fault('lease.invalid', '缺少 clientId 或 requesterId');
    const changed = this.prune();
    const t = this.now();

    if (!this.holder || this.holder.clientId !== holderId) {
      if (changed) this.emit({ type: 'lease.changed', snapshot: this.cloneSnapshot() });
      throw new Fault('lease.not_holder', '当前设备不是项目控制主机');
    }

    if (!this.pendingRequest || this.pendingRequest.clientId !== requesterId) {
      const snap = this.cloneSnapshot();
      if (changed) this.emit({ type: 'lease.changed', snapshot: snap });
      return { ok: false, snapshot: snap };
    }

    if (accept) {
      this.holder = {
        clientId: this.pendingRequest.clientId,
        label: this.pendingRequest.label,
        acquiredAt: t,
        expiresAt: t + this.leaseTtlMs,
      };
      this.pendingRequest = null;
      const snap = this.cloneSnapshot();
      this.emit({ type: 'lease.changed', snapshot: snap });
      return { ok: true, snapshot: snap };
    }

    this.pendingRequest = null;
    const snap = this.cloneSnapshot();
    this.emit({ type: 'lease.rejected', targetClientId: requesterId, snapshot: snap });
    this.emit({ type: 'lease.changed', snapshot: snap });
    return { ok: true, snapshot: snap };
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
    this.pendingRequest = null;
  }
}
