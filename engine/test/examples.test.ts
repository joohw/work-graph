import { kindsOf } from '../../examples/kinds';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Fault, contextFor, readGraph, runGraph, type Host, type KindSpec } from '../index';
import { ProcessConnectorRuntime } from '../../server/connector';
import { ProjectKindRegistry } from '../../server/kinds';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DIR = path.join(ROOT, 'examples', 'llm-benchmark');

function hostFor(base: string, kinds: readonly KindSpec[]): Host {
  return {
    readModule: (file) => {
      const raw = JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8')) as {
        nodes?: Array<{ id?: string; data?: { url?: string } }>;
      };
      if (file === 'model-benchmark.wg.json') {
        const call = raw.nodes?.find((node) => node.id === 'call');
        if (call?.data) call.data.url = `${base}/v1/chat/completions`;
      }
      const graph = readGraph(raw);
      if (graph instanceof Fault) throw graph;
      return graph;
    },
    kinds,
    readWeights: (file) => {
      throw new Error(`no weights ${file}`);
    },
  };
}

function startMock(): Promise<{ base: string; stop: () => Promise<void> }> {
  const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'llm-benchmark-server.mjs')], {
    cwd: ROOT,
    env: { ...process.env, LLM_BENCH_PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new Error(`mock server did not start: ${stderr}`));
    }, 5000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
      const match = /http:\/\/127\.0\.0\.1:(\d+)/.exec(stdout);
      if (!match || settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        base: `http://127.0.0.1:${match[1]}`,
        stop: () =>
          new Promise<void>((done) => {
            if (child.exitCode !== null) {
              done();
              return;
            }
            child.once('exit', () => done());
            child.kill();
          }),
      });
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`mock server exited with ${code}: ${stderr}`));
    });
  });
}

test('the LLM benchmark example runs against the local mock model server', async () => {
  const mock = await startMock();
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-ex-kinds-'));
  try {
    const baseKinds = kindsOf('llm-benchmark');
    const registry = new ProjectKindRegistry(cache);
    const snap = await registry.reload(DIR, new Set(baseKinds.map((k) => k.type)));
    assert.deepEqual(snap.errors, []);
    const kinds = [...baseKinds, ...registry.specs()];

    const raw = JSON.parse(fs.readFileSync(path.join(DIR, 'main.wg.json'), 'utf8')) as unknown;
    const graph = readGraph(raw);
    assert.ok(!(graph instanceof Fault), 'main graph should be valid');

    const report = await runGraph(graph, contextFor(hostFor(mock.base, kinds), undefined, { connector: new ProcessConnectorRuntime() }), {
      mode: 'play',
    });
    const failed = Object.values(report.nodes).filter((r) => r.state === 'failed');
    assert.deepEqual(failed, []);
    assert.equal(report.nodes['benchFast/parse']?.value, '391');
    assert.equal(report.nodes['benchFast/score']?.value, 100);
    assert.equal(report.nodes['benchBalanced/score']?.value, 85);
    assert.equal(report.nodes['benchReasoning/score']?.value, 0);
    const html = String(report.nodes.previewReport?.value ?? '');
    assert.equal(html, report.nodes.leaderboard?.value);
    assert.match(html, /<h3>LLM Benchmark<\/h3>/);
    assert.match(html, /<strong>Average score: <\/strong>61\.7/);
    assert.match(html, /<td>1<\/td><td>deepseek-v4\.1-flash<\/td><td>100\.0<\/td>/);
    assert.match(html, /<td>2<\/td><td>glm-5\.3<\/td><td>85\.0<\/td>/);
    assert.match(html, /<td>3<\/td><td>kimi-k3<\/td><td>0\.0<\/td>/);
    assert.equal(report.ports['benchFast:scoreOut']?.value, 100);

    const moduleRaw = JSON.parse(fs.readFileSync(path.join(DIR, 'model-benchmark.wg.json'), 'utf8')) as unknown;
    assert.ok(!(readGraph(moduleRaw) instanceof Fault), 'model benchmark module should be valid');
  } finally {
    await mock.stop();
    fs.rmSync(cache, { recursive: true, force: true });
  }
});

test('the LLM benchmark layouts name the example nodes', () => {
  const main = JSON.parse(fs.readFileSync(path.join(DIR, 'main.layout.json'), 'utf8')) as {
    format: string;
    version: number;
    positions: Record<string, { x: number; y: number }>;
  };
  assert.equal(main.format, 'work-graph-layout');
  assert.equal(main.version, 1);
  for (const id of ['prompt', 'expected', 'benchFast', 'benchBalanced', 'benchReasoning', 'leaderboard', 'previewReport']) {
    assert.ok(main.positions[id], `main layout should position ${id}`);
    assert.ok(Number.isFinite(main.positions[id].x));
    assert.ok(Number.isFinite(main.positions[id].y));
  }

  const moduleLayout = JSON.parse(fs.readFileSync(path.join(DIR, 'model-benchmark.layout.json'), 'utf8')) as {
    format: string;
    version: number;
    positions: Record<string, { x: number; y: number }>;
  };
  assert.equal(moduleLayout.format, 'work-graph-layout');
  assert.equal(moduleLayout.version, 1);
  for (const id of ['prompt', 'model', 'expected', 'body', 'call', 'parse', 'score', 'answer', 'scoreOut']) {
    assert.ok(moduleLayout.positions[id], `module layout should position ${id}`);
  }
});

test('the cellular automaton art example kinds pass tests and the graph renders PNG artwork', async () => {
  const caDir = path.join(ROOT, 'examples', 'cellular-automaton-art');
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-ca-kinds-'));
  try {
    const baseKinds = kindsOf('cellular-automaton-art');
    const registry = new ProjectKindRegistry(cache);
    const snap = await registry.reload(caDir, new Set(baseKinds.map((k) => k.type)));
    assert.deepEqual(snap.errors, []);

    for (const type of ['caVoter', 'caSmooth', 'caBlur', 'caRender']) {
      const report = await registry.testKind(type);
      assert.ok(report.ok, `${type} kind tests failed: ${JSON.stringify(report.cases)}`);
    }

    const kinds = [...baseKinds, ...registry.specs()];
    const raw = JSON.parse(fs.readFileSync(path.join(caDir, 'main.wg.json'), 'utf8')) as unknown;
    const graph = readGraph(raw);
    assert.ok(!(graph instanceof Fault), 'cellular-automaton-art main graph should be valid');

    const caHost: Host = {
      kinds,
      readModule: (file) => {
        throw new Error(`no module ${file}`);
      },
      readWeights: (file) => {
        throw new Error(`no weights ${file}`);
      },
    };
    const report = await runGraph(graph, contextFor(caHost), { mode: 'play' });
    const failed = Object.values(report.nodes).filter((r) => r.state === 'failed');
    assert.deepEqual(failed, []);

    const voterGrid = report.nodes.voter?.value as number[][];
    assert.equal(voterGrid.length, 200);
    assert.equal(voterGrid[0]?.length, 200);

    const html = String(report.nodes.artwork?.value ?? '');
    assert.equal(html, report.nodes.render?.value);
    const match = /src="data:image\/png;base64,([^"]+)"/.exec(html);
    assert.ok(match, 'render output should contain an embedded PNG data URI');
    const pngBytes = Buffer.from(match[1], 'base64');
    assert.deepEqual([...pngBytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);

    const layout = JSON.parse(fs.readFileSync(path.join(caDir, 'main.layout.json'), 'utf8')) as {
      format: string;
      version: number;
      positions: Record<string, { x: number; y: number }>;
    };
    assert.equal(layout.format, 'work-graph-layout');
    assert.equal(layout.version, 1);
    for (const id of ['voter', 'smooth', 'blur', 'render', 'artwork']) {
      assert.ok(layout.positions[id], `layout should position ${id}`);
    }
  } finally {
    fs.rmSync(cache, { recursive: true, force: true });
  }
});
