import {
  Fault,
  newId,
  runWorkerTask,
  type ConnectorRequest,
  type ConnectorRuntime,
  type Value,
  type WorkerTask,
} from '../engine';

function isMatrix(value: unknown): value is number[][] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    Array.isArray(value[0]) &&
    value.every(
      (row) =>
        Array.isArray(row) &&
        row.length === value[0].length &&
        row.every((x) => typeof x === 'number' && Number.isFinite(x)),
    )
  );
}

// Executes connector nodes through local process workers (`wg-worker/0`). The first runtime supports the http driver
// (`httpRequest` kind); the same adapter can dispatch future drivers by task.runtime.kind.
export class ProcessConnectorRuntime implements ConnectorRuntime {
  async run(request: ConnectorRequest): Promise<Value> {
    const task: WorkerTask = {
      taskId: newId('task'),
      runtime: { kind: request.driver },
      config: request.data,
      inputs: request.inputs,
      timeoutMs: request.timeoutMs,
    };
    const result = await runWorkerTask(task, {
      timeoutMs: request.timeoutMs,
      ...(request.signal ? { signal: request.signal } : {}),
    });
    if (result.status === 'cancelled') {
      throw new Fault('run.cancelled', result.error?.message ?? '运行已停止');
    }
    if (result.status === 'failed') {
      throw new Fault(result.error?.code ?? 'connector.failed', result.error?.message ?? '连接器执行失败');
    }
    const value = result.outputs?.out;
    if (typeof value === 'string') return value;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (isMatrix(value)) return value;
    throw new Fault('connector.bad_output', '连接器输出必须是数字、文字或矩阵');
  }
}
