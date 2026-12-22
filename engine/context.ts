import { runExec } from './exec';
import type { Context, Host, RunControl } from './types';

// Builds the context the engine uses to reach the outside world. `control` lets a run be paused, stepped, or stopped.
export function contextFor(host: Host, control?: RunControl): Context {
  return {
    host,
    control,
    runExec: (code, inputs, timeoutMs) => runExec(code, inputs, timeoutMs, control?.signal),
  };
}
