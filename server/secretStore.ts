import { randomUUID } from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Fault } from '../engine';

const SECRET_KEY_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const SECRET_PLACEHOLDER_RE = /\{\{\s*secret:([A-Za-z_][A-Za-z0-9_.-]{0,127})\s*\}\}/g;
const LOCKED_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

interface SecretFile {
  version: 1;
  secrets: Record<string, string>;
}

function normalizeSecretKey(raw: string): string {
  const trimmed = raw.trim();
  const key = trimmed.startsWith('secret:') ? trimmed.slice('secret:'.length).trim() : trimmed;
  if (!SECRET_KEY_RE.test(key)) {
    throw new Fault('secret.invalid', `无效的密钥名称：${raw}`);
  }
  return key;
}

function parseSecretDump(raw: string): Record<string, string> {
  const parsed = JSON.parse(raw) as unknown;
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('secrets.json 格式无效');
  }
  const obj = parsed as { version?: unknown; secrets?: unknown };
  if (obj.version !== 1 || typeof obj.secrets !== 'object' || obj.secrets === null || Array.isArray(obj.secrets)) {
    throw new Error('不支持的 secrets.json 版本或结构');
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj.secrets)) {
    if (!SECRET_KEY_RE.test(k) || typeof v !== 'string') continue;
    out[k] = v;
  }
  return out;
}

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

async function saveSecretsFile(file: string, secrets: Record<string, string>): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  const payload: SecretFile = { version: 1, secrets };
  await fs.writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  try {
    await retryLocked(() => fs.rename(tmp, file));
  } catch (err) {
    await fs.rm(tmp, { force: true });
    throw err;
  }
}

export interface SecretReader {
  listKeys(): string[];
  has(rawKey: string): boolean;
  get(rawKey: string): string | undefined;
  env(): Record<string, string>;
  values(): string[];
  resolveRef(ref: string): string;
  resolveText(text: string): string;
  resolveConfig<T>(value: T): T;
}

function resolveTextWith(text: string, resolveRef: (ref: string) => string): string {
  if (!text.includes('{{')) return text;
  return text.replace(SECRET_PLACEHOLDER_RE, (_full, rawKey: string) => resolveRef(rawKey));
}

function resolveConfigWith<T>(value: T, resolveText: (text: string) => string): T {
  const visit = (item: unknown): unknown => {
    if (typeof item === 'string') return resolveText(item);
    if (Array.isArray(item)) return item.map(visit);
    if (typeof item === 'object' && item !== null) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(item)) out[k] = visit(v);
      return out;
    }
    return item;
  };
  return visit(value) as T;
}

// File-backed secret store (either per-project in runtime/secrets.json or global in data/secrets.json).
export class SecretStore implements SecretReader {
  private readonly data: Record<string, string>;
  private writeChain: Promise<void> = Promise.resolve();

  private constructor(
    private readonly file: string,
    initial: Record<string, string> = {},
  ) {
    this.data = { ...initial };
  }

  static async open(file: string): Promise<SecretStore> {
    try {
      const text = await retryLocked(() => fs.readFile(file, 'utf8'));
      return new SecretStore(file, parseSecretDump(text));
    } catch (err) {
      if (typeof err === 'object' && err !== null && (err as NodeJS.ErrnoException).code === 'ENOENT') {
        return new SecretStore(file);
      }
      throw err;
    }
  }

  static openSync(file: string): SecretStore {
    try {
      const text = fsSync.readFileSync(file, 'utf8');
      return new SecretStore(file, parseSecretDump(text));
    } catch (err) {
      if (typeof err === 'object' && err !== null && (err as NodeJS.ErrnoException).code === 'ENOENT') {
        return new SecretStore(file);
      }
      throw err;
    }
  }

  listKeys(): string[] {
    return Object.keys(this.data).sort();
  }

  has(rawKey: string): boolean {
    const key = normalizeSecretKey(rawKey);
    return Object.hasOwn(this.data, key);
  }

  get(rawKey: string): string | undefined {
    const key = normalizeSecretKey(rawKey);
    return Object.hasOwn(this.data, key) ? this.data[key] : undefined;
  }

  env(): Record<string, string> {
    return { ...this.data };
  }

  values(): string[] {
    return Object.values(this.data).filter((v) => v.length > 0);
  }

  resolveRef(ref: string): string {
    const key = normalizeSecretKey(ref);
    if (!Object.hasOwn(this.data, key)) {
      throw new Fault('secret.missing', `缺少项目密钥：${key}`);
    }
    return this.data[key];
  }

  resolveText(text: string): string {
    return resolveTextWith(text, (ref) => this.resolveRef(ref));
  }

  resolveConfig<T>(value: T): T {
    return resolveConfigWith(value, (text) => this.resolveText(text));
  }

  async set(rawKey: string, value: string): Promise<void> {
    await this.setMany({ [rawKey]: value });
  }

  async setMany(entries: Record<string, string>): Promise<void> {
    const normalized: Array<[string, string]> = [];
    for (const [rawKey, value] of Object.entries(entries)) {
      if (typeof value !== 'string') {
        throw new Fault('secret.invalid', `密钥 ${rawKey} 的值必须是字符串`);
      }
      normalized.push([normalizeSecretKey(rawKey), value]);
    }
    this.writeChain = this.writeChain.then(async () => {
      for (const [key, value] of normalized) {
        this.data[key] = value;
      }
      await saveSecretsFile(this.file, this.data);
    });
    return this.writeChain;
  }

  async delete(rawKey: string): Promise<boolean> {
    const key = normalizeSecretKey(rawKey);
    let existed = false;
    this.writeChain = this.writeChain.then(async () => {
      if (!Object.hasOwn(this.data, key)) return;
      existed = true;
      delete this.data[key];
      await saveSecretsFile(this.file, this.data);
    });
    await this.writeChain;
    return existed;
  }
}

export function findSecretPlaceholders(value: unknown): string[] {
  const found = new Set<string>();
  const visit = (item: unknown): void => {
    if (typeof item === 'string') {
      if (!item.includes('{{')) return;
      for (const match of item.matchAll(SECRET_PLACEHOLDER_RE)) {
        if (match[1]) found.add(match[1]);
      }
      return;
    }
    if (Array.isArray(item)) {
      for (const el of item) visit(el);
      return;
    }
    if (typeof item === 'object' && item !== null) {
      for (const v of Object.values(item)) visit(v);
    }
  };
  visit(value);
  return [...found];
}

// Combines a primary (project-scoped) secret store with a fallback (global) store.
// Project entries override global entries with the same key; values from both are redacted.
export class LayeredSecretReader implements SecretReader {
  constructor(
    private readonly primary: SecretStore,
    private readonly fallback?: SecretStore,
  ) {}

  listKeys(): string[] {
    if (!this.fallback) return this.primary.listKeys();
    const keys = new Set([...this.fallback.listKeys(), ...this.primary.listKeys()]);
    return [...keys].sort();
  }

  has(rawKey: string): boolean {
    const key = normalizeSecretKey(rawKey);
    return this.primary.has(key) || (this.fallback?.has(key) ?? false);
  }

  get(rawKey: string): string | undefined {
    const key = normalizeSecretKey(rawKey);
    const own = this.primary.get(key);
    return own !== undefined ? own : this.fallback?.get(key);
  }

  env(): Record<string, string> {
    if (!this.fallback) return this.primary.env();
    return {
      ...this.fallback.env(),
      ...this.primary.env(),
    };
  }

  values(): string[] {
    if (!this.fallback) return this.primary.values();
    return [...new Set([...this.fallback.values(), ...this.primary.values()])];
  }

  resolveRef(ref: string): string {
    const key = normalizeSecretKey(ref);
    const val = this.get(key);
    if (val === undefined) {
      throw new Fault('secret.missing', `缺少项目密钥：${key}`);
    }
    return val;
  }

  resolveText(text: string): string {
    return resolveTextWith(text, (ref) => this.resolveRef(ref));
  }

  resolveConfig<T>(value: T): T {
    return resolveConfigWith(value, (text) => this.resolveText(text));
  }
}
