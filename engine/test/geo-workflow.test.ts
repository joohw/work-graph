import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { kindsOf } from '../../examples/kinds';
import { Fault, contextFor, readGraph, runGraph, type Host } from '../index';
import { ProcessConnectorRuntime } from '../../server/connector';
import { ProjectKindRegistry } from '../../server/kinds';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DIR = path.join(ROOT, 'examples', 'geo-workflow');

function startMock(): Promise<{ base: string; stop: () => Promise<void> }> {
  const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'geo-mock-server.mjs')], {
    cwd: ROOT,
    env: { ...process.env, GEO_MOCK_PORT: '0' },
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
      reject(new Error(`GEO mock server did not start: ${stderr}`));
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
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on('exit', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`GEO mock server exited with ${code}: ${stderr}`));
    });
  });
}

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8')) as Record<string, unknown>;
}

test('the GEO workflow kinds pass tests and the graph renders a visibility report against the local mock', async () => {
  const mock = await startMock();
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-geo-kinds-'));
  try {
    const baseKinds = kindsOf('geo-workflow');
    const registry = new ProjectKindRegistry(cache);
    const snapshot = await registry.reload(DIR, new Set(baseKinds.map((kind) => kind.type)));
    assert.deepEqual(snapshot.errors, []);

    for (const type of ['geoLines', 'geoProfile', 'geoRequest', 'geoEvaluate', 'geoReport']) {
      const kindReport = await registry.testKind(type);
      assert.ok(kindReport.ok, `${type} kind tests failed: ${JSON.stringify(kindReport.cases)}`);
    }

    const kinds = [...baseKinds, ...registry.specs()];
    const graph = readGraph(readJson('main.wg.json'));
    assert.ok(!(graph instanceof Fault), 'GEO main graph should be valid');

    const host: Host = {
      kinds,
      readModule: (file) => {
        const raw = readJson(file);
        if (file === 'geo-engine.wg.json') {
          for (const node of raw.nodes as Array<{ id?: string; data?: { url?: string } }>) {
            if (node.id?.startsWith('call') && node.data) node.data.url = `${mock.base}/v1/chat/completions`;
          }
        }
        const moduleGraph = readGraph(raw);
        if (moduleGraph instanceof Fault) throw moduleGraph;
        return moduleGraph;
      },
      readWeights: (file) => {
        throw new Error(`no weights ${file}`);
      },
    };

    const report = await runGraph(graph, contextFor(host, undefined, { connector: new ProcessConnectorRuntime() }), {
      mode: 'play',
    });
    const failed = Object.values(report.nodes).filter((node) => node.state === 'failed');
    assert.deepEqual(failed, []);

    const evaluations = Object.fromEntries(
      ['engineA', 'engineB', 'engineC'].flatMap((engine) =>
        [1, 2, 3].map((query) => {
          const raw = report.nodes[`${engine}/eval${query}`]?.value;
          assert.equal(typeof raw, 'string', `${engine}/eval${query} should produce JSON text`);
          return [`${engine}/eval${query}`, JSON.parse(raw as string) as { mentioned: boolean; cited: boolean }];
        }),
      ),
    ) as Record<string, { mentioned: boolean; cited: boolean }>;
    assert.deepEqual(
      Object.fromEntries(Object.entries(evaluations).map(([key, value]) => [key, [value.mentioned, value.cited]])),
      {
        'engineA/eval1': [true, true],
        'engineA/eval2': [true, true],
        'engineA/eval3': [true, false],
        'engineB/eval1': [false, false],
        'engineB/eval2': [false, false],
        'engineB/eval3': [true, false],
        'engineC/eval1': [true, true],
        'engineC/eval2': [false, false],
        'engineC/eval3': [true, true],
      },
    );
    assert.equal(report.ports['engineA:r1']?.value, report.nodes['engineA/eval1']?.value);

    const html = String(report.nodes.report?.value ?? '');
    assert.equal(html, report.nodes.preview?.value);
    assert.match(html, /<h2>GEO 可见度审计<\/h2>/);
    assert.match(html, /data-metric="visibility-index">60\.0</);
    assert.match(html, /data-metric="mention-rate">66\.7%</);
    assert.match(html, /data-metric="citation-rate">44\.4%</);
    assert.match(html, /data-metric="voice-share">24\.0%</);
    assert.match(
      html,
      /<tr><td class="geo-strong">ChatGPT<\/td><td class="geo-num">3<\/td><td class="geo-num">100\.0%<\/td><td class="geo-num">66\.7%<\/td><td class="geo-num geo-strong">90\.0<\/td><\/tr>/,
    );
    assert.match(
      html,
      /<tr><td class="geo-strong">Perplexity<\/td><td class="geo-num">3<\/td><td class="geo-num">33\.3%<\/td><td class="geo-num">0\.0%<\/td><td class="geo-num geo-strong">23\.3<\/td><\/tr>/,
    );
    assert.match(html, /<strong>make\.com<\/strong>/);
    assert.match(html, /FlowPilot<em>本品牌<\/em>/);
    assert.match(html, /title="n8n">n8n<\/span>.*?geo-bar-count">8</s);
    assert.match(html, /补齐低可见度问题/);
    assert.match(html, /如何自动处理发票审批流程/);
    assert.match(html, /口径：/);

    const engineModule = readGraph(readJson('geo-engine.wg.json'));
    assert.ok(!(engineModule instanceof Fault), 'GEO engine module graph should be valid');

    for (const [graphFile, layoutFile] of [
      ['main.wg.json', 'main.layout.json'],
      ['geo-engine.wg.json', 'geo-engine.layout.json'],
    ] as const) {
      const graphRaw = readJson(graphFile) as { nodes: Array<{ id: string }> };
      const layout = readJson(layoutFile) as {
        format: string;
        version: number;
        positions: Record<string, { x: number; y: number }>;
      };
      assert.equal(layout.format, 'work-graph-layout');
      assert.equal(layout.version, 1);
      assert.deepEqual(Object.keys(layout.positions).sort(), graphRaw.nodes.map((node) => node.id).sort());
      for (const point of Object.values(layout.positions)) {
        assert.ok(Number.isFinite(point.x));
        assert.ok(Number.isFinite(point.y));
      }
    }
  } finally {
    await mock.stop();
    fs.rmSync(cache, { recursive: true, force: true });
  }
});
