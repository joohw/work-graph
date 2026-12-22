import { runExec } from './exec';
import type { Context, Host } from './types';

export * from './types';
export { runGraph, type RunOptions } from './graph';
export { applyCommand, type Applied, type Command, type CommandContext, type Point } from './commands';
export { FORMAT_NAME, FORMAT_VERSION, newId, readGraph } from './document';
export { checkConnection, shapeOf, type Candidate, type Shape } from './ports';
export { KINDS, kindOf, portTypeOf, type KindSpec, type Role } from './registry';
export { runExec } from './exec';

export function contextFor(host: Host): Context {
  return { host, runExec };
}
