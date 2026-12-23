import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_UPSTREAM = 'https://opencode.ai/inference/openai/v1';

// Minimal .env parser: KEY=VALUE lines, # comments, optional single/double quotes. Existing env wins.
export function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadEnvFile(path.join(ROOT, '.env.local'));

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function readBody(req, limit = 20 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// Local gateway for examples/llm-benchmark. It keeps the OpenCode API key out of graph documents and forwards
// OpenAI-compatible chat/completions requests to OpenCode inference.
export function createOpenCodeGateway({
  apiKey = process.env.OPENCODE_API_KEY,
  upstream = process.env.OPENCODE_BASE_URL || DEFAULT_UPSTREAM,
  session = process.env.OPENCODE_SESSION_ID || `work-graph-${randomUUID()}`,
} = {}) {
  if (!apiKey) throw new Error('Missing OPENCODE_API_KEY (set it in the environment or in .env.local at the project root)');
  const base = upstream.replace(/\/+$/, '');
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/')) {
      sendJson(res, 200, { ok: true, upstream: base });
      return;
    }
    if (req.method !== 'POST' || url.pathname !== '/v1/chat/completions') {
      sendJson(res, 404, { error: { message: 'not found' } });
      return;
    }
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      sendJson(res, 400, { error: { message: 'invalid json' } });
      return;
    }
    let upstreamRes;
    try {
      upstreamRes = await fetch(`${base}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
          'user-agent': 'work-graph-llm-benchmark/0.1',
          'x-opencode-session': session,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      sendJson(res, 502, { error: { message: `OpenCode upstream error: ${err instanceof Error ? err.message : String(err)}` } });
      return;
    }
    const text = await upstreamRes.text();
    const contentType = upstreamRes.headers.get('content-type') || 'application/json; charset=utf-8';
    res.writeHead(upstreamRes.status, { 'content-type': contentType });
    res.end(text);
  });
}

export async function startOpenCodeGateway({ port = Number(process.env.OPENCODE_GATEWAY_PORT ?? 8788), host = '127.0.0.1', ...options } = {}) {
  const server = createOpenCodeGateway(options);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  const address = server.address();
  const actualPort = typeof address === 'object' && address ? address.port : port;
  return {
    server,
    url: `http://${host}:${actualPort}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  try {
    const started = await startOpenCodeGateway();
    console.log(`OpenCode gateway listening on ${started.url}`);
    console.log(`Forwarding /v1/chat/completions to ${process.env.OPENCODE_BASE_URL || DEFAULT_UPSTREAM}/chat/completions`);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
