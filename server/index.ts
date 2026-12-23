import path from 'node:path';
import { createAppServer } from './app';
import { ProjectRuntimeManager } from './runtime';

// Backend runtime server. Serves the project-scoped execution API, run stores, secrets, and legacy local routes.
const PORT = Number(process.env.PORT ?? 55554);
const HOST = process.env.HOST ?? '0.0.0.0';
const DATA_DIR = process.env.WORK_GRAPH_DATA_DIR
  ? path.resolve(process.env.WORK_GRAPH_DATA_DIR)
  : path.resolve(process.cwd(), 'data');

const runtimes = new ProjectRuntimeManager(DATA_DIR);
await runtimes.init();

const server = createAppServer(runtimes);

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  server.close();
  await Promise.all(runtimes.allRuntimes().map((rt) => rt.dispose().catch(() => undefined)));
  process.exit(0);
}

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

server.listen(PORT, HOST, () => {
  console.log(`work-graph server: http://${HOST === '0.0.0.0' ? '127.0.0.1' : HOST}:${PORT} (bound ${HOST})`);
});
