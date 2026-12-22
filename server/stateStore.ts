import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { LocalStateStore, type StateDump } from '../engine';

async function loadDump(file: string): Promise<StateDump | undefined> {
  try {
    const text = await fs.readFile(file, 'utf8');
    return JSON.parse(text) as StateDump;
  } catch (err) {
    if (typeof err === 'object' && err !== null && (err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
}

async function saveDump(file: string, dump: StateDump): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  await fs.writeFile(tmp, `${JSON.stringify(dump, null, 2)}\n`, 'utf8');
  await fs.rename(tmp, file);
}

// File-backed local StateStore. State survives restarts; leases are in-memory and intentionally do not.
export class FileStateStore extends LocalStateStore {
  private constructor(file: string, initial?: StateDump) {
    super({
      initial,
      persist: (dump) => saveDump(file, dump),
    });
  }

  static async open(file: string): Promise<FileStateStore> {
    return new FileStateStore(file, await loadDump(file));
  }
}
