import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { faultInfoOf, isPlainObject, type McpCallContext, type McpDeps, type McpToolDef } from './mcpContext';
import { MCP_INSTRUCTIONS, MCP_RESOURCES, findMcpResource } from './mcpDocs';
import { GRAPH_MCP_TOOLS } from './mcpGraphTools';
import { PROJECT_MCP_TOOLS } from './mcpProjectTools';

export type { McpCallContext, McpDeps } from './mcpContext';

const MCP_PROTOCOL_VERSION = '2025-03-26';

interface JsonRpcRequest {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

const TOOLS: McpToolDef[] = [...PROJECT_MCP_TOOLS, ...GRAPH_MCP_TOOLS];
const TOOL_MAP = new Map(TOOLS.map((t) => [t.name, t] as const));

export function createMcpHandler(deps: McpDeps) {
  const sessions = new Set<string>();
  const sseStreams = new Set<ServerResponse>();

  const broadcastNotification = (method: string, params: Record<string, unknown> = {}) => {
    const payload = JSON.stringify({ jsonrpc: '2.0', method, params });
    for (const res of sseStreams) {
      res.write(`event: message\ndata: ${payload}\n\n`);
    }
  };

  async function handleRpc(
    req: JsonRpcRequest,
    ctx: McpCallContext,
  ): Promise<{ response?: unknown; sessionId?: string }> {
    const hasId = req.id !== undefined && req.id !== null;
    const method = typeof req.method === 'string' ? req.method : '';
    const params = isPlainObject(req.params) ? req.params : {};

    if (!hasId) {
      return {};
    }

    const ok = (result: unknown) => ({ jsonrpc: '2.0', id: req.id, result });
    const rpcErr = (code: number, message: string, data?: unknown) => ({
      jsonrpc: '2.0',
      id: req.id,
      error: { code, message, ...(data !== undefined ? { data } : {}) },
    });

    if (method === 'initialize') {
      const sessionId = randomUUID();
      sessions.add(sessionId);
      return {
        sessionId,
        response: ok({
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: true },
            resources: {},
          },
          serverInfo: { name: 'work-graph', version: '0.1.0' },
          instructions: MCP_INSTRUCTIONS,
        }),
      };
    }

    if (method === 'ping') {
      return { response: ok({}) };
    }

    if (method === 'resources/list') {
      return {
        response: ok({
          resources: MCP_RESOURCES.map(({ uri, name, description, mimeType }) => ({
            uri,
            name,
            description,
            mimeType,
          })),
        }),
      };
    }

    if (method === 'resources/read') {
      const uri = typeof params.uri === 'string' ? params.uri : '';
      const entry = findMcpResource(uri);
      if (!entry) {
        return { response: rpcErr(-32602, `未知的 MCP 资源：${uri}`) };
      }
      return {
        response: ok({
          contents: [
            {
              uri: entry.uri,
              mimeType: entry.mimeType,
              text: entry.text,
            },
          ],
        }),
      };
    }

    if (method === 'tools/list') {
      return {
        response: ok({
          tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
        }),
      };
    }

    if (method === 'tools/call') {
      const name = typeof params.name === 'string' ? params.name : '';
      const tool = TOOL_MAP.get(name);
      if (!tool) {
        return { response: rpcErr(-32602, `未知的 MCP 工具：${name}`) };
      }
      const args = isPlainObject(params.arguments) ? params.arguments : {};
      try {
        const result = await tool.handler(args, deps, ctx);
        if (name.startsWith('kind.') && name !== 'kind.list' && name !== 'kind.get' && name !== 'kind.test') {
          broadcastNotification('notifications/tools/list_changed');
        }
        return {
          response: ok({
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
            structuredContent: result,
            isError: false,
          }),
        };
      } catch (err) {
        const info = faultInfoOf(err);
        return {
          response: ok({
            content: [{ type: 'text', text: JSON.stringify(info, null, 2) }],
            structuredContent: info,
            isError: true,
          }),
        };
      }
    }

    return { response: rpcErr(-32601, `不支持的 MCP 方法：${method}`) };
  }

  return async function handleMcpHttp(
    req: IncomingMessage,
    res: ServerResponse,
    readJsonBody: () => Promise<unknown>,
    ctx: McpCallContext = {},
  ): Promise<void> {
    if (req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write(': mcp connected\n\n');
      sseStreams.add(res);
      const ping = setInterval(() => res.write(': ping\n\n'), 30_000);
      req.on('close', () => {
        clearInterval(ping);
        sseStreams.delete(res);
      });
      return;
    }

    if (req.method === 'DELETE') {
      const sid = req.headers['mcp-session-id'];
      if (typeof sid === 'string') sessions.delete(sid);
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Method Not Allowed' }));
      return;
    }

    let body: unknown;
    try {
      body = await readJsonBody();
    } catch {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
      return;
    }

    if (Array.isArray(body)) {
      const responses: unknown[] = [];
      let sessionId: string | undefined;
      for (const item of body) {
        if (!isPlainObject(item)) continue;
        const out = await handleRpc(item as JsonRpcRequest, ctx);
        if (out.sessionId) sessionId = out.sessionId;
        if (out.response !== undefined) responses.push(out.response);
      }
      if (responses.length === 0) {
        res.writeHead(202);
        res.end();
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/json; charset=utf-8',
        ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
      });
      res.end(JSON.stringify(responses));
      return;
    }

    if (!isPlainObject(body)) {
      res.writeHead(400, { 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }));
      return;
    }

    const out = await handleRpc(body as JsonRpcRequest, ctx);
    if (out.response === undefined) {
      res.writeHead(202);
      res.end();
      return;
    }
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      ...(out.sessionId ? { 'mcp-session-id': out.sessionId } : {}),
    });
    res.end(JSON.stringify(out.response));
  };
}
