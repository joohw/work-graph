import type { IncomingMessage, ServerResponse } from 'node:http';
import { Fault, type EdgeRecord, type GraphRecord, type NodeRecord } from '../engine';

const MAX_BODY_BYTES = 20 * 1024 * 1024;

export function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

export function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export async function readJson(req: IncomingMessage): Promise<unknown> {
  try {
    return JSON.parse(await readBody(req));
  } catch {
    throw new Error('请求体不是有效的 JSON');
  }
}

export async function readOptionalJson(req: IncomingMessage): Promise<unknown> {
  const raw = await readBody(req);
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error('请求体不是有效的 JSON');
  }
}

function remoteHostOf(req: IncomingMessage): string | undefined {
  const forwarded = req.headers['x-forwarded-for'];
  const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded ?? req.socket.remoteAddress;
  if (!raw) return undefined;
  const first = raw.split(',')[0].trim().replace(/^::ffff:/, '');
  return first || undefined;
}

export function clientIdOf(req: IncomingMessage): string | undefined {
  const header = req.headers['x-wg-client-id'];
  const value = Array.isArray(header) ? header[0] : header;
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function clientIdFrom(req: IncomingMessage, body: unknown): string | undefined {
  const fromHeader = clientIdOf(req);
  if (fromHeader) return fromHeader;
  if (typeof body === 'object' && body !== null) {
    const raw = (body as { clientId?: unknown }).clientId;
    if (typeof raw === 'string' && raw.trim()) return raw.trim();
  }
  return undefined;
}

export function clientLabelOf(req: IncomingMessage, rawLabel?: unknown): string {
  const label = typeof rawLabel === 'string' && rawLabel.trim() ? rawLabel.trim() : '';
  const host = remoteHostOf(req);
  const isLocal = !host || host === '127.0.0.1' || host === '::1' || host === 'localhost';
  if (label && isLocal) return label;
  if (label && host) return `${label} (${host})`;
  if (host) return isLocal ? '本机客户端' : host;
  return '未知客户端';
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function requireGraphPath(url: URL): string {
  const graphPath = url.searchParams.get('path') ?? '';
  if (!graphPath) throw new Error('缺少图文件路径');
  return graphPath;
}

export function graphOfBody(body: unknown): GraphRecord | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const graph = body as { nodes?: unknown; edges?: unknown };
  if (!Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) return undefined;
  return { nodes: graph.nodes as NodeRecord[], edges: graph.edges as EdgeRecord[] };
}

export function faultStatus(err: unknown): number {
  if (!(err instanceof Fault)) return 500;
  if (err.code === 'trigger.unauthorized') return 401;
  if (err.code === 'project.read_only') return 403;
  if (err.code === 'project.locked') return 423;
  if (err.code === 'run.not_found' || err.code === 'project.not_found' || err.code === 'trigger.not_found') return 404;
  if (
    err.code === 'run.exists' ||
    err.code === 'run.not_active' ||
    err.code === 'run.state' ||
    err.code === 'project.exists' ||
    err.code === 'lease.not_holder' ||
    err.code === 'trigger.edit_mode' ||
    err.code === 'trigger.no_graph'
  ) {
    return 409;
  }
  return 400;
}

export function projectOfUrl(url: URL): string | undefined {
  const p = url.searchParams.get('project');
  return p && p.trim() ? p.trim() : undefined;
}

export function projectIdOfUrl(url: URL): string | undefined {
  const p = url.searchParams.get('projectId');
  return p && p.trim() ? p.trim() : undefined;
}

export function projectOfBody(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const raw = (body as { project?: unknown }).project;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

export function projectIdOfBody(body: unknown): string | undefined {
  if (typeof body !== 'object' || body === null) return undefined;
  const raw = (body as { projectId?: unknown }).projectId;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}
