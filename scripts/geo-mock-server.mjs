import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

// Deterministic OpenAI-compatible responses for examples/geo-workflow. The default scenario is the fictional brand
// FlowPilot answering the three questions shipped in main.wg.json. Unknown questions get a generic answer
// without any brand, competitor or URL, so the workflow still runs if the user edits an input while offline.
const SCENARIO = {
  brand: 'FlowPilot',
  domain: 'flowpilot.example',
  competitors: ['Zapier', 'Make', 'n8n'],
  models: ['geo-chatgpt', 'geo-perplexity', 'geo-google'],
};

const ANSWERS = {
  automation: {
    chatgpt: [
      'Workflow automation tools for small teams can be chosen by cost to adopt: FlowPilot (flowpilot.example) offers visual orchestration and small-team approval templates and is quick to get started; Zapier has the largest app integration catalog; Make suits more complex branching and data handling; n8n suits teams that want self-hosting or deep customization.',
      'Source: https://www.g2.com/categories/workflow-automation',
      'https://flowpilot.example/guides/small-team-workflows',
    ],
    perplexity: [
      'According to recent tool reviews, workflow automation tools commonly chosen by small teams include: 1. Zapier: the broadest integration ecosystem, good for connecting SaaS without code; 2. Make: more flexible visual scenarios for complex logic; 3. n8n: self-hostable and suited to teams with technical skills. Compare price, integration count and approval-flow capability when choosing.',
      'Source: https://zapier.com/automation',
      'https://www.make.com/en/integrations',
      'https://n8n.io/workflows/',
    ],
    google: [
      "Both FlowPilot and Zapier suit small teams. FlowPilot's strengths are approval templates and a light onboarding experience, while Zapier has more app integrations. If you need self-hosting, also consider n8n.",
      'Source: https://flowpilot.example/guides/small-team-workflows',
      'https://zapier.com/integrations',
    ],
  },
  invoice: {
    chatgpt: [
      "Automating invoice approval can be split into four steps: 1) collect invoices by email or forms; 2) use OCR to extract invoice number, amount, tax ID and vendor; 3) route approvers by amount and department; 4) after approval, write back to the finance system and archive. With tooling, you can quickly build with FlowPilot's invoice approval template, or combine OCR, email and spreadsheet nodes with Make or Zapier.",
      'Source: https://flowpilot.example/templates/invoice-approval',
      'https://www.make.com/en/templates',
    ],
    perplexity: [
      'Invoice approval automation usually combines OCR + a rules engine + human approval: first use OCR to recognize invoice fields, then check duplicates and amounts, finally route through multi-level approvals by threshold and sync to the ERP. Common tools for this are Make, Zapier or n8n, each with different strengths in OCR integrations and approval templates.',
      'Source: https://www.make.com/en/automation',
      'https://zapier.com/apps/ocr',
    ],
    google: [
      'To automate invoice approval, first collect invoices by email or scanning, extract key fields with OCR and check for duplicates, then set approvers by amount tiers, and finally write back to the finance system. Common tools include Make, n8n and Zapier.',
      'Source: https://www.make.com/en/automation',
      'https://n8n.io/workflows/invoice-approval',
    ],
  },
  'open-source': {
    chatgpt: [
      'Open-source alternatives to n8n include Activepieces, Node-RED, Dify and others: Activepieces focuses on business process automation, Node-RED suits IoT and event streams, and Dify leans toward LLM application orchestration. If you only want a managed experience without requiring open source, take a look at FlowPilot; n8n itself also supports self-hosting.',
      'Source: https://github.com/activepieces/activepieces',
      'https://nodered.org/',
    ],
    perplexity: [
      'The main open-source alternatives to n8n are Activepieces, Node-RED and Dify. Activepieces offers an MIT-licensed core workflow engine; Node-RED is based on Node.js and suits event-driven automation; Dify focuses on LLM workflows. FlowPilot is a commercial managed product, not an open-source alternative.',
      'Source: https://github.com/activepieces/activepieces',
      'https://docs.dify.ai/',
    ],
    google: [
      'Open-source alternatives to n8n include Activepieces, Node-RED and Dify. If your team lacks operations capacity, you can also use the commercial managed option FlowPilot, though it is not open source itself.',
      'Source: https://github.com/activepieces/activepieces',
      'https://flowpilot.example/compare/n8n-alternatives',
    ],
  },
};

function engineFamily(model) {
  const lower = String(model ?? '').toLowerCase();
  if (lower.includes('perplexity') || lower.includes('sonar')) return 'perplexity';
  if (lower.includes('google') || lower.includes('gemini')) return 'google';
  if (lower.includes('chatgpt') || lower.includes('openai') || lower.includes('gpt')) return 'chatgpt';
  return '';
}

function topicOf(query) {
  const lower = String(query ?? '').toLowerCase();
  if (lower.includes('n8n') || lower.includes('open source') || lower.includes('open-source') || lower.includes('alternative')) {
    return 'open-source';
  }
  if (lower.includes('invoice')) return 'invoice';
  if (lower.includes('workflow') || lower.includes('automation')) return 'automation';
  return '';
}

function answerFor(model, query) {
  const family = engineFamily(model);
  const topic = topicOf(query);
  const parts = family && topic ? ANSWERS[topic]?.[family] : undefined;
  if (parts) return parts.join('\n');
  return `For "${query}", start by clarifying the process goals, budget and your team's technical skills, then compare candidate tools. This offline example has no sample answer for that question; use the default questions or get an answer through a real model gateway.`;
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

export function createGeoMockServer() {
  return createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && (url.pathname === '/health' || url.pathname === '/')) {
      sendJson(res, 200, { ok: true, service: 'geo-workflow-mock', scenario: 'FlowPilot', models: SCENARIO.models });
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
    const lastUser = [...messages].reverse().find((message) => message?.role === 'user');
    const query = typeof lastUser?.content === 'string' ? lastUser.content : '';
    const content = answerFor(model, query);
    const promptTokens = Math.max(1, Math.ceil((query.length + 90) / 2));
    const completionTokens = Math.max(1, Math.ceil(content.length / 2));
    sendJson(res, 200, {
      id: 'chatcmpl-geo-mock',
      object: 'chat.completion',
      created: 0,
      model,
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
      },
    });
  });
}

export async function startGeoMockServer({ port = Number(process.env.GEO_MOCK_PORT ?? 8790), host = '127.0.0.1' } = {}) {
  const server = createGeoMockServer();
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
  const started = await startGeoMockServer();
  console.log(`GEO mock server: ${started.url}`);
  console.log('POST /v1/chat/completions (OpenAI-compatible, deterministic offline scenario)');
  process.on('SIGINT', () => {
    started.close().finally(() => process.exit(0));
  });
}
