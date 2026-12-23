import { numberOf, type KindSpec } from '../../engine/registry';
import type { ConnectorRetry } from '../../engine/types';

const HTTP_RETRY: ConnectorRetry = { maxAttempts: 3, backoffMs: 250 };

// The kinds of the GEO workflow use case. The analysis kinds are dynamic packages under kinds/; httpRequest is the
// same connector kind the LLM benchmark use case keeps a copy of.
export const KINDS: KindSpec[] = [
  {
    type: 'httpRequest',
    label: 'HTTP 请求',
    role: 'connector',
    inputs: [],
    variadic: 'text',
    output: 'text',
    defaultData: { label: 'HTTP 请求', method: 'GET', url: '', headers: {}, body: '', timeoutMs: 10000 },
    connector: {
      driver: 'http',
      operation: 'request',
      effects: true,
      idempotency: 'key',
      timeoutMs: 10000,
      retry: HTTP_RETRY,
    },
    compute: (data, inputs, ctx) => {
      const timeoutMs = Math.max(1, Math.round(numberOf(data, 'timeoutMs', 10000)));
      return ctx.runConnector({
        kind: 'httpRequest',
        driver: 'http',
        operation: 'request',
        data,
        inputs,
        timeoutMs,
        retry: HTTP_RETRY,
        idempotency: 'key',
        ...(ctx.control?.signal ? { signal: ctx.control.signal } : {}),
      });
    },
  },
];
