import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

// Deterministic OpenAI-compatible responses for examples/geo-workflow. The default scenario is the fictional brand
// FlowPilot answering the three Chinese questions shipped in main.wg.json. Unknown questions get a generic answer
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
      '适合小团队的工作流自动化工具可以按落地成本来选：FlowPilot（flowpilot.example）提供可视化编排和小团队审批模板，上手较快；Zapier 的应用集成数量最多；Make 适合更复杂的分支与数据处理；n8n 适合希望自托管或深度定制的团队。',
      '来源：https://www.g2.com/categories/workflow-automation',
      'https://flowpilot.example/guides/small-team-workflows',
    ],
    perplexity: [
      '根据近期的工具评测，小团队常选的工作流自动化工具包括：1. Zapier：集成生态最广，适合无代码连接 SaaS；2. Make：可视化场景更灵活，适合复杂逻辑；3. n8n：可自托管，适合有技术背景的团队。选择时可重点比较价格、集成数量与审批流能力。',
      '来源：https://zapier.com/automation',
      'https://www.make.com/en/integrations',
      'https://n8n.io/workflows/',
    ],
    google: [
      'FlowPilot 和 Zapier 都适合小团队。FlowPilot 的优势是审批模板和轻量上手，Zapier 的优势是应用集成更多。若需要自托管，可以再考虑 n8n。',
      '来源：https://flowpilot.example/guides/small-team-workflows',
      'https://zapier.com/integrations',
    ],
  },
  invoice: {
    chatgpt: [
      '自动处理发票审批可以拆成四步：1）通过邮箱或表单收集发票；2）OCR 提取发票号、金额、税号和供应商；3）按金额与部门路由审批人；4）审批通过后写回财务系统并归档。工具上可以用 FlowPilot 的发票审批模板快速搭建，也可以用 Make 或 Zapier 组合 OCR、邮件和表格节点。',
      '来源：https://flowpilot.example/templates/invoice-approval',
      'https://www.make.com/en/templates',
    ],
    perplexity: [
      '发票审批自动化通常采用 OCR + 规则引擎 + 人工审批的组合：先用 OCR 识别发票字段，再校验重复与金额，最后按阈值走多级审批并同步到 ERP。实现时常见的工具是 Make、Zapier 或 n8n，不同产品在 OCR 集成与审批模板上各有侧重。',
      '来源：https://www.make.com/en/automation',
      'https://zapier.com/apps/ocr',
    ],
    google: [
      '自动处理发票审批可以这样做：先由邮箱或扫描采集发票，用 OCR 抽取关键字段并查重，然后按金额分级设置审批人，最后回写财务系统。常见实现工具包括 Make、n8n 和 Zapier。',
      '来源：https://www.make.com/en/automation',
      'https://n8n.io/workflows/invoice-approval',
    ],
  },
  'open-source': {
    chatgpt: [
      'n8n 的开源替代方案包括 Activepieces、Node-RED、Dify 等：Activepieces 偏业务流程自动化，Node-RED 适合 IoT 与事件流，Dify 更偏 LLM 应用编排。如果只是想要托管式体验而不要求开源，可以看看 FlowPilot；n8n 本身也支持自托管。',
      '来源：https://github.com/activepieces/activepieces',
      'https://nodered.org/',
    ],
    perplexity: [
      'n8n 的开源替代方案主要有 Activepieces、Node-RED 和 Dify。Activepieces 提供 MIT 许可的核心流程引擎；Node-RED 基于 Node.js，适合事件驱动自动化；Dify 专注 LLM 工作流。FlowPilot 是商业托管产品，不属于开源替代。',
      '来源：https://github.com/activepieces/activepieces',
      'https://docs.dify.ai/',
    ],
    google: [
      'n8n 的开源替代方案有 Activepieces、Node-RED、Dify 等。若团队没有运维精力，也可以使用商业托管方案 FlowPilot，但它本身不开源。',
      '来源：https://github.com/activepieces/activepieces',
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
  if (lower.includes('n8n') || lower.includes('开源') || lower.includes('open source') || lower.includes('alternative')) {
    return 'open-source';
  }
  if (lower.includes('发票') || lower.includes('invoice')) return 'invoice';
  if (lower.includes('工作流') || lower.includes('workflow') || lower.includes('自动化')) return 'automation';
  return '';
}

function answerFor(model, query) {
  const family = engineFamily(model);
  const topic = topicOf(query);
  const parts = family && topic ? ANSWERS[topic]?.[family] : undefined;
  if (parts) return parts.join('\n');
  return `关于「${query}」，建议先明确流程目标、预算和团队的技术能力，再对比候选工具。当前离线示例没有这个问题的样本答案，请换用默认问题，或通过真实模型网关获取回答。`;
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
