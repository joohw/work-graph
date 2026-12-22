import { contextFor, runGraph, type GraphRecord, type RunReport, type Value } from '../engine';
import { displayValue, type CalcTiming, type CalcValue, type RunResult } from '../src/calc/calc';
import { host } from './host';

// The browser sees numbers and text as they are, and a matrix as its shape only: it never shows elements.
function summary(v: Value): CalcValue {
  return typeof v === 'number' || typeof v === 'string' ? v : displayValue(v);
}

// Keys are paths: "c1/f" is node f inside cluster c1. The view shows the scope that is open.
function toRunResult(report: RunReport): RunResult {
  const values: Record<string, CalcValue> = {};
  const timing: Record<string, CalcTiming> = {};
  const errors: Record<string, string> = {};
  const failed: string[] = [];
  for (const [key, result] of [...Object.entries(report.nodes), ...Object.entries(report.ports)]) {
    if (result.value !== undefined) values[key] = summary(result.value);
  }
  for (const [key, result] of Object.entries(report.nodes)) {
    timing[key] = { start: result.start, end: result.end };
    if (result.state === 'failed' && result.error) {
      errors[key] = result.error.message;
      failed.push(key);
    }
    if (result.state === 'blocked') errors[key] = '上游节点出错，未运行';
  }
  return { values, timing, errors, failed };
}

export async function evaluateGraph(graph: GraphRecord): Promise<RunResult> {
  return toRunResult(await runGraph(graph, contextFor(host), { mode: 'play' }));
}

// A test run binds each test input of the graph to its boundary input.
export async function evaluateTest(graph: GraphRecord): Promise<RunResult> {
  return toRunResult(await runGraph(graph, contextFor(host), { mode: 'test' }));
}
