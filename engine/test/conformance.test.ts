import { allKinds } from '../../examples/kinds';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  checkConnection,
  contextFor,
  keyOf,
  runGraph,
  type Candidate,
  type GraphRecord,
  type Host,
  type Ref,
  type Result,
  type RunReport,
} from '../index';

interface Case {
  name: string;
  description: string;
  document: GraphRecord;
  command?: { name: string; payload: Candidate };
  run?: { mode: 'play' | 'test' };
  expect: {
    ok?: boolean;
    error?: { code: string };
    values?: Record<string, unknown>;
    states?: Record<string, { state: string; rootCause?: Ref }>;
  };
}

// The conformance cases use no modules and no weights.
const noHost: Host = {
  readModule: (file) => {
    throw new Error(`no module in conformance: ${file}`);
  },
  kinds: allKinds(),
  readWeights: (file) => {
    throw new Error(`no weights in conformance: ${file}`);
  },
};

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(here, '../../protocol/conformance');

function lookup(report: RunReport, key: string): Result | undefined {
  return report.nodes[key] ?? report.ports[key];
}

// Every blocked node leads, through blockedBy, to a failed node that is its rootCause.
function checkBlame(report: RunReport): void {
  for (const [key, result] of Object.entries(report.nodes)) {
    if (result.state !== 'blocked') continue;
    const seen = new Set<string>();
    let current: Result = result;
    while (current.state === 'blocked') {
      assert.ok(current.blockedBy, `${key} has no blockedBy`);
      const next: Result | undefined = report.nodes[keyOf(current.blockedBy.path, current.blockedBy.nodeId)];
      assert.ok(next, `${key} is blocked by a missing node`);
      const id = keyOf(next.ref.path, next.ref.nodeId);
      assert.ok(!seen.has(id), `${key}: blockedBy loops`);
      seen.add(id);
      current = next;
    }
    assert.equal(current.state, 'failed', key);
    assert.deepEqual(current.ref, result.rootCause, key);
  }
}

for (const file of fs
  .readdirSync(dir)
  .filter((f) => f.endsWith('.json'))
  .sort()) {
  const c = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as Case;
  test(c.name, async () => {
    if (c.command) {
      assert.equal(c.command.name, 'edge.connect', 'only edge.connect commands are covered so far');
      const fault = checkConnection(c.document, c.command.payload, noHost);
      if (c.expect.ok === false) assert.equal(fault?.code, c.expect.error?.code);
      else assert.equal(fault, undefined);
    }
    if (c.run) {
      const report = await runGraph(c.document, contextFor(noHost), { mode: c.run.mode });
      for (const [key, expected] of Object.entries(c.expect.values ?? {})) {
        const result = lookup(report, key);
        assert.ok(result, `no result for ${key}`);
        assert.deepEqual(result.value, expected, key);
      }
      for (const [key, want] of Object.entries(c.expect.states ?? {})) {
        const result = lookup(report, key);
        assert.ok(result, `no result for ${key}`);
        assert.equal(result.state, want.state, key);
        if (want.rootCause) assert.deepEqual(result.rootCause, want.rootCause, key);
      }
      checkBlame(report);
    }
  });
}
