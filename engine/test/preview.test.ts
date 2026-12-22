import { allKinds } from '../../examples/kinds';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contextFor, readGraph, runGraph, type Host } from '../index';

const host: Host = {
  readModule: (file) => {
    throw new Error(`no module ${file}`);
  },
  kinds: allKinds(),
  readWeights: (file) => {
    throw new Error(`no weights ${file}`);
  },
};

test('a preview node passes its input text through and has no output port', async () => {
  const raw = {
    format: 'work-graph',
    version: 1,
    nodes: [
      { id: 'n', type: 'calcNumber', data: { value: 7 } },
      { id: 'fmt', type: 'calcFormat', data: { precision: 1, grouping: false } },
      { id: 'preview', type: 'preview', data: { label: '报告', format: 'html' } },
    ],
    edges: [
      { id: 'e1', source: 'n', target: 'fmt', targetHandle: 'in' },
      { id: 'e2', source: 'fmt', target: 'preview', targetHandle: 'in' },
    ],
  };
  const graph = readGraph(raw);
  assert.ok(!(graph instanceof Error));
  const report = await runGraph(graph as never, contextFor(host), { mode: 'play' });
  assert.equal(report.nodes.preview?.state, 'done');
  assert.equal(report.nodes.preview?.value, '7.0');
  assert.equal(Object.keys(report.ports).filter((key) => key.startsWith('preview')).length, 0);
});

test('a text node gives its value as text to a preview', async () => {
  const raw = {
    format: 'work-graph',
    version: 1,
    nodes: [
      { id: 't', type: 'calcText', data: { value: 'hello', initial: '' } },
      { id: 'preview', type: 'preview', data: { label: '预览', format: 'text' } },
    ],
    edges: [{ id: 'e1', source: 't', target: 'preview', targetHandle: 'in' }],
  };
  const graph = readGraph(raw);
  assert.ok(!(graph instanceof Error));
  const report = await runGraph(graph as never, contextFor(host), { mode: 'play' });
  assert.equal(report.nodes.t?.value, 'hello');
  assert.equal(report.nodes.preview?.value, 'hello');
});

test('a preview node without an input waits', async () => {
  const raw = {
    format: 'work-graph',
    version: 1,
    nodes: [{ id: 'preview', type: 'preview', data: { label: '预览', format: 'text' } }],
    edges: [],
  };
  const graph = readGraph(raw);
  const report = await runGraph(graph as never, contextFor(host), { mode: 'play' });
  assert.equal(report.nodes.preview?.state, 'waiting');
  assert.equal(report.nodes.preview?.value, undefined);
});
