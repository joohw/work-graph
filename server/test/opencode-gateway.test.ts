import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

function startGateway(upstream: string, key: string): Promise<{ url: string; stop: () => Promise<void> }> {
  const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'opencode-gateway.mjs')], {
    cwd: ROOT,
    env: {
      ...process.env,
      OPENCODE_API_KEY: key,
      OPENCODE_BASE_URL: upstream,
      OPENCODE_GATEWAY_PORT: '0',
      OPENCODE_SESSION_ID: 'test-session-1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`gateway did not start: ${stderr}`));
    }, 5000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      const match = /http:\/\/127\.0\.0\.1:(\d+)/.exec(stdout);
      if (!match || settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        url: `http://127.0.0.1:${match[1]}`,
        stop: () =>
          new Promise<void>((done) => {
            if (child.exitCode !== null) {
              done();
              return;
            }
            child.once('exit', () => done());
            child.kill();
          }),
      });
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`gateway exited with ${code}: ${stderr}`));
    });
  });
}

test('opencode gateway injects the bearer token and forwards chat completions', async () => {
  let seenAuth: string | undefined;
  let seenSession: string | undefined;
  let seenUserAgent: string | undefined;
  let seenBody: unknown;
  const upstream = createServer(async (req, res) => {
    seenAuth = typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined;
    seenSession = typeof req.headers['x-opencode-session'] === 'string' ? req.headers['x-opencode-session'] : undefined;
    seenUserAgent = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined;
    let body = '';
    for await (const chunk of req) body += String(chunk);
    seenBody = JSON.parse(body);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'ok', choices: [{ message: { role: 'assistant', content: '391' } }] }));
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upstreamPort = (upstream.address() as AddressInfo).port;
  const gateway = await startGateway(`http://127.0.0.1:${upstreamPort}`, 'test-secret-key');
  try {
    const request = { model: 'deepseek-v4.1-flash', messages: [{ role: 'user', content: '17 x 23?' }] };
    const response = await fetch(`${gateway.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(request),
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as { choices: Array<{ message: { content: string } }> };
    assert.equal(body.choices[0].message.content, '391');
    assert.equal(seenAuth, 'Bearer test-secret-key');
    assert.match(seenSession ?? '', /^test-session-1$/);
    assert.equal(seenUserAgent, 'work-graph-llm-benchmark/0.1');
    assert.deepEqual(seenBody, request);

    const health = (await (await fetch(`${gateway.url}/health`)).json()) as { ok: boolean; upstream: string };
    assert.equal(health.ok, true);
    assert.equal(health.upstream, `http://127.0.0.1:${upstreamPort}`);
  } finally {
    await gateway.stop();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
  }
});
