import type { FaultInfo } from './types';

// Minimal OS environment keys allowed into an isolated worker/exec child process.
// Host secrets (API keys, cloud tokens, server credentials) are excluded unless explicitly injected.
const SAFE_ENV_UPPER = new Set([
  'PATH',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TZ',
  'NODE_ENV',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS',
  'SYSTEMROOT',
  'COMSPEC',
  'WINDIR',
  'PATHEXT',
  'OS',
  'PROCESSOR_ARCHITECTURE',
  'NUMBER_OF_PROCESSORS',
]);

const TEMP_ENV_UPPER = new Set(['TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE']);

export interface ExecutionIsolation {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  isolateEnv?: boolean;
  redact?: readonly string[];
}

export interface BuildIsolatedEnvOptions {
  env?: NodeJS.ProcessEnv;
  workDir?: string;
  baseEnv?: NodeJS.ProcessEnv;
}

export function buildIsolatedEnv(options: BuildIsolatedEnvOptions = {}): NodeJS.ProcessEnv {
  const source = options.baseEnv ?? process.env;
  const out: NodeJS.ProcessEnv = {};

  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (SAFE_ENV_UPPER.has(upper) || (!options.workDir && TEMP_ENV_UPPER.has(upper))) {
      out[key] = value;
    }
  }

  if (options.workDir) {
    out.TMP = options.workDir;
    out.TEMP = options.workDir;
    out.TMPDIR = options.workDir;
    out.HOME = options.workDir;
    out.USERPROFILE = options.workDir;
  }

  if (options.env) {
    for (const [key, value] of Object.entries(options.env)) {
      if (value !== undefined) out[key] = value;
    }
  }

  return out;
}

function normalizedSecrets(secrets?: readonly string[]): string[] {
  if (!secrets || secrets.length === 0) return [];
  const unique = new Set<string>();
  for (const s of secrets) {
    // Skip very short values (< 4 chars) to avoid masking ordinary digits/words in logs and messages.
    if (typeof s === 'string' && s.length >= 4) unique.add(s);
  }
  return [...unique].sort((a, b) => b.length - a.length);
}

export function redactText(text: string, secrets?: readonly string[]): string {
  const list = normalizedSecrets(secrets);
  if (list.length === 0 || !text) return text;
  let out = text;
  for (const secret of list) {
    if (out.includes(secret)) out = out.split(secret).join('***');
  }
  return out;
}

export function redactValue(value: unknown, secrets?: readonly string[]): unknown {
  const list = normalizedSecrets(secrets);
  if (list.length === 0) return value;
  const visit = (item: unknown): unknown => {
    if (typeof item === 'string') return redactText(item, list);
    if (Array.isArray(item)) return item.map(visit);
    if (typeof item === 'object' && item !== null) {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(item)) out[k] = visit(v);
      return out;
    }
    return item;
  };
  return visit(value);
}

export function redactFaultInfo<T extends FaultInfo>(error: T, secrets?: readonly string[]): T {
  const list = normalizedSecrets(secrets);
  if (list.length === 0) return error;
  return {
    ...error,
    message: redactText(error.message, list),
  };
}
