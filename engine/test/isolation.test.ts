import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildIsolatedEnv, Fault, redactText, runExec, runWorkerTask } from '../index';

test('buildIsolatedEnv excludes host secrets, preserves safe OS keys, and binds workDir', () => {
  const env = buildIsolatedEnv({
    baseEnv: {
      PATH: '/usr/bin',
      HOST_SECRET: 'super-secret-value',
      OPENCODE_API_KEY: 'sk-host-only',
      TEMP: '/host/tmp',
    },
    workDir: '/proj/work',
    env: { PROJECT_TOKEN: 'proj-123' },
  });

  assert.equal(env.PATH, '/usr/bin');
  assert.equal(env.HOST_SECRET, undefined);
  assert.equal(env.OPENCODE_API_KEY, undefined);
  assert.equal(env.TEMP, '/proj/work');
  assert.equal(env.TMP, '/proj/work');
  assert.equal(env.HOME, '/proj/work');
  assert.equal(env.PROJECT_TOKEN, 'proj-123');
});

test('redactText masks secrets longest-first without touching short values', () => {
  assert.equal(
    redactText('bearer sk-secret-12345 and sk-secret', ['sk-secret', 'sk-secret-12345', '12']),
    'bearer *** and ***',
  );
});

test('runWorkerTask isolates cwd and env and redacts secrets from logs and errors', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wg-worker-iso-'));
  const prevHostVar = process.env.WG_HOST_ONLY_TEST_SECRET;
  process.env.WG_HOST_ONLY_TEST_SECRET = 'host-should-not-leak';
  try {
    const ok = await runWorkerTask(
      {
        taskId: 'iso-1',
        runtime: { kind: 'node' },
        config: {
          code: `
            console.log("token=" + process.env.PROJ_SECRET);
            return JSON.stringify({
              cwd: process.cwd(),
              hostLeak: process.env.WG_HOST_ONLY_TEST_SECRET ?? null,
              projSecret: process.env.PROJ_SECRET ?? null
            });
          `,
        },
        inputs: [],
        timeoutMs: 3000,
      },
      {
        cwd: dir,
        isolateEnv: true,
        env: { PROJ_SECRET: 'proj-secret-9999' },
        redact: ['proj-secret-9999'],
      },
    );

    assert.equal(ok.status, 'succeeded');
    const parsed = JSON.parse(String(ok.outputs?.out)) as {
      cwd: string;
      hostLeak: string | null;
      projSecret: string | null;
    };
    assert.equal(await fs.realpath(parsed.cwd), await fs.realpath(dir));
    assert.equal(parsed.hostLeak, null);
    assert.equal(parsed.projSecret, 'proj-secret-9999');
    assert.equal(ok.logs[0]?.message, 'token=***');

    const failed = await runWorkerTask(
      {
        taskId: 'iso-2',
        runtime: { kind: 'node' },
        config: { code: 'throw new Error("bad key: proj-secret-9999");' },
        inputs: [],
        timeoutMs: 3000,
      },
      {
        cwd: dir,
        isolateEnv: true,
        env: { PROJ_SECRET: 'proj-secret-9999' },
        redact: ['proj-secret-9999'],
      },
    );
    assert.equal(failed.status, 'failed');
    assert.equal(failed.error?.message, 'bad key: ***');
  } finally {
    if (prevHostVar === undefined) delete process.env.WG_HOST_ONLY_TEST_SECRET;
    else process.env.WG_HOST_ONLY_TEST_SECRET = prevHostVar;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('runExec isolates cwd and env and redacts secret values in error messages', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wg-exec-iso-'));
  const prevHostVar = process.env.WG_HOST_ONLY_EXEC_SECRET;
  process.env.WG_HOST_ONLY_EXEC_SECRET = 'exec-host-leak';
  try {
    const out = await runExec(
      'return JSON.stringify({ cwd: process.cwd(), host: process.env.WG_HOST_ONLY_EXEC_SECRET ?? null, proj: process.env.EXEC_SECRET ?? null });',
      [],
      3000,
      undefined,
      {
        cwd: dir,
        isolateEnv: true,
        env: { EXEC_SECRET: 'exec-secret-7777' },
        redact: ['exec-secret-7777'],
      },
    );
    const parsed = JSON.parse(String(out)) as { cwd: string; host: string | null; proj: string | null };
    assert.equal(await fs.realpath(parsed.cwd), await fs.realpath(dir));
    assert.equal(parsed.host, null);
    assert.equal(parsed.proj, 'exec-secret-7777');

    await assert.rejects(
      runExec('throw new Error("leaked exec-secret-7777");', [], 3000, undefined, {
        cwd: dir,
        isolateEnv: true,
        env: { EXEC_SECRET: 'exec-secret-7777' },
        redact: ['exec-secret-7777'],
      }),
      (err: unknown) => err instanceof Fault && err.code === 'exec.error' && err.message === 'leaked ***',
    );
  } finally {
    if (prevHostVar === undefined) delete process.env.WG_HOST_ONLY_EXEC_SECRET;
    else process.env.WG_HOST_ONLY_EXEC_SECRET = prevHostVar;
    await fs.rm(dir, { recursive: true, force: true });
  }
});
