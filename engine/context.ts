import { runExec } from './exec';
import { Fault, type ConnectorRuntime, type Context, type Host, type RunControl } from './types';

export interface ContextOptions {
  connector?: ConnectorRuntime;
}

// Builds the context the engine uses to reach the outside world. `control` lets a run be paused, stepped, or stopped;
// `connector` is the runtime that executes connector nodes.
export function contextFor(host: Host, control?: RunControl, options: ContextOptions = {}): Context {
  const connector = options.connector;
  return {
    host,
    control,
    ...(connector ? { connector } : {}),
    runExec: (code, inputs, timeoutMs) => runExec(code, inputs, timeoutMs, control?.signal),
    runConnector: (request) => {
      if (!connector) return Promise.reject(new Fault('connector.unavailable', '没有可用的连接器运行时'));
      return connector.run(request);
    },
  };
}
