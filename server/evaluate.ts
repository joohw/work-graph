import type { RunReport, Value } from '../engine';
import type { CalcTiming, CalcValue, RunResult } from '../src/calc/calc';

// The browser sees numbers and text as they are, and a matrix as its shape only: it never shows elements.
function summary(v: Value): CalcValue {
  return typeof v === 'number' || typeof v === 'string' ? v : `${v.length}×${v[0]?.length ?? 0}`;
}

// Keys are paths: "c1/f" is node f inside cluster c1. The view shows the scope that is open.
export function toRunResult(report: RunReport): RunResult {
  const values: Record<string, CalcValue> = {};
  const timing: Record<string, CalcTiming> = {};
  const errors: Record<string, string> = {};
  const failed: string[] = [];
  const durations: Record<string, number> = {};
  for (const [key, result] of [...Object.entries(report.nodes), ...Object.entries(report.ports)]) {
    if (result.value !== undefined) values[key] = summary(result.value);
  }
  for (const [key, result] of Object.entries(report.nodes)) {
    timing[key] = { start: result.start, end: result.end };
    if (typeof result.elapsedMs === 'number') durations[key] = result.elapsedMs;
    if (result.state === 'failed' && result.error) {
      errors[key] = result.error.message;
      failed.push(key);
    }
    if (result.state === 'blocked') errors[key] = '上游节点出错，未运行';
  }
  return { values, timing, errors, failed, durations };
}
