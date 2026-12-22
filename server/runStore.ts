import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { RunCheckpoint, RunEvent, RunRecord, RunStore } from '../engine';

const RUN_ID = /^[A-Za-z0-9_-]+$/;

// Local persistent run store: one JSON record and one JSONL event log per run under the data directory.
// Records are replaced atomically; event logs are append-only. The store is intentionally simple; a database-backed
// RunStore can implement the same interface later.
export class FileRunStore implements RunStore {
  constructor(
    private readonly dir: string,
    // Moves a written temporary file over its target. Tests replace it to simulate a file that Windows reports as locked.
    private readonly replace: (from: string, to: string) => Promise<void> = (from, to) => fs.rename(from, to),
  ) {}

  // Moves a fully written temporary file over the target. A temporary file left by a move that gives up is removed.
  private async replaceFile(tmp: string, file: string): Promise<void> {
    try {
      await retryLocked(() => this.replace(tmp, file));
    } catch (err) {
      await fs.rm(tmp, { force: true });
      throw err;
    }
  }

  private idOf(id: string): string {
    if (!RUN_ID.test(id)) throw new Error(`无效的运行 id：${id}`);
    return id;
  }

  private recordPath(id: string): string {
    return path.join(this.dir, `${this.idOf(id)}.json`);
  }

  private eventsPath(id: string): string {
    return path.join(this.dir, `${this.idOf(id)}.events.jsonl`);
  }

  private checkpointDir(runId: string): string {
    return path.join(this.dir, 'checkpoints', this.idOf(runId));
  }

  private checkpointPath(checkpoint: RunCheckpoint): string {
    return path.join(this.checkpointDir(checkpoint.runId), `${this.idOf(checkpoint.id)}.json`);
  }

  async save(run: RunRecord): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    const file = this.recordPath(run.id);
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(run, null, 2)}\n`, 'utf8');
    await this.replaceFile(tmp, file);
  }

  async load(id: string): Promise<RunRecord | undefined> {
    try {
      const text = await retryLocked(() => fs.readFile(this.recordPath(id), 'utf8'));
      return JSON.parse(text) as RunRecord;
    } catch (err) {
      if (isNotFound(err)) return undefined;
      throw err;
    }
  }

  async list(): Promise<RunRecord[]> {
    let names: string[];
    try {
      names = await fs.readdir(this.dir);
    } catch (err) {
      if (isNotFound(err)) return [];
      throw err;
    }
    const ids = names
      .filter((name) => name.endsWith('.json') && !name.endsWith('.events.jsonl'))
      .map((name) => name.slice(0, -'.json'.length))
      .filter((id) => RUN_ID.test(id));
    const runs = await Promise.all(ids.map((id) => this.load(id)));
    return runs.filter((run): run is RunRecord => run !== undefined);
  }

  async append(event: RunEvent): Promise<void> {
    await fs.mkdir(this.dir, { recursive: true });
    await fs.appendFile(this.eventsPath(event.runId), `${JSON.stringify(event)}\n`, 'utf8');
  }

  async events(runId: string, afterSeq = 0): Promise<RunEvent[]> {
    let text: string;
    try {
      text = await fs.readFile(this.eventsPath(runId), 'utf8');
    } catch (err) {
      if (isNotFound(err)) return [];
      throw err;
    }
    const events: RunEvent[] = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      const event = JSON.parse(line) as RunEvent;
      if (event.seq > afterSeq) events.push(event);
    }
    return events.sort((a, b) => a.seq - b.seq);
  }

  async saveCheckpoint(checkpoint: RunCheckpoint): Promise<void> {
    const file = this.checkpointPath(checkpoint);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
    await fs.writeFile(tmp, `${JSON.stringify(checkpoint, null, 2)}\n`, 'utf8');
    await this.replaceFile(tmp, file);
  }

  async listCheckpoints(runId: string): Promise<RunCheckpoint[]> {
    let names: string[];
    try {
      names = await fs.readdir(this.checkpointDir(runId));
    } catch (err) {
      if (isNotFound(err)) return [];
      throw err;
    }
    const ids = names
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.slice(0, -'.json'.length))
      .filter((id) => RUN_ID.test(id));
    const checkpoints = await Promise.all(
      ids.map(async (id) => {
        const text = await fs.readFile(path.join(this.checkpointDir(runId), `${id}.json`), 'utf8');
        return JSON.parse(text) as RunCheckpoint;
      }),
    );
    return checkpoints.sort((a, b) => a.createdAt - b.createdAt);
  }
}

function isNotFound(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as NodeJS.ErrnoException).code === 'ENOENT';
}

// On Windows, replacing a record fails with EPERM while a poll is reading it. The conflict clears within milliseconds,
// so the store retries it; failing the write would leave the run marked as running on disk.
const LOCKED_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

async function retryLocked<T>(action: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await action();
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (!code || !LOCKED_CODES.has(code) || attempt >= 20) throw err;
      await new Promise((resolve) => setTimeout(resolve, 5 * attempt));
    }
  }
}
