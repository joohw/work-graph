import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const defaultAnswers = {
  'deepseek-v4.1-flash': '391',
  'glm-5.3': '17 × 23 = 391, so the final answer is 391.',
  'kimi-k3': 'About 400',
  // Aliases kept for older local copies of the example.
  'fast-1': '391',
  'balanced-1': '17 × 23 = 391, so the final answer is 391.',
  'reasoning-1': 'About 400',
};

function answerFor(model, prompt) {
  if (Object.prototype.hasOwnProperty.call(defaultAnswers, model)) return defaultAnswers[model];
  if (typeof prompt === 'string' && prompt.includes('17') && prompt.includes('23')) return '391';
  return 'unknown model';
}

function readBody(req, limit = 1024 * 1024) {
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

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

// Local OpenAI-compatible mock used by examples/llm-benchmark. It lets the example run offline without API keys.
// Replace the call URL in the example with a local gateway to benchmark real models.
export function createLlmBenchmarkServer() {
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/')) {
      sendJson(res, 200, { ok: true, models: Object.keys(defaultAnswers) });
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
    const model = typeof body?.model === 'string' ? body.model : 'unknown';
    const messages = Array.isArray(body?.messages) ? body.messages : [];
    const lastUser = [...messages].reverse().find((m) => m?.role === 'user');
    const prompt = typeof lastUser?.content === 'string' ? lastUser.content : '';
    const content = answerFor(model, prompt);
    const promptTokens = Math.max(1, Math.ceil((prompt.length + 20) / 4));
    const completionTokens = Math.max(1, Math.ceil(content.length / 4));
    sendJson(res, 200, {
      id: `chatcmpl-mock-${Date.now()}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model,
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content },
          finish_reason: 'stop',
        },
      ],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
      },
    });
  });
}

export async function startLlmBenchmarkServer({ port = Number(process.env.LLM_BENCH_PORT ?? 8788), host = '127.0.0.1' } = {}) {
  const server = createLlmBenchmarkServer();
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
  const started = await startLlmBenchmarkServer();
  console.log(`LLM benchmark mock server: ${started.url}`);
  console.log('POST /v1/chat/completions (OpenAI-compatible)');
  process.on('SIGINT', () => {
    started.close().finally(() => process.exit(0));
  });
}
