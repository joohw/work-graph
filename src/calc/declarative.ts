import type { ControlOption, KindSpec, NodeControlSpec } from '../../engine/registry';
import { translate } from '../i18n';

export interface NormalizedOption {
  value: string;
  label: string;
}

export function normalizeOptions(options: readonly ControlOption[]): NormalizedOption[] {
  return options.map((opt) =>
    typeof opt === 'string'
      ? { value: opt, label: opt }
      : { value: opt.value, label: opt.label ?? opt.value },
  );
}

export function clampControlNumber(value: number, min?: number, max?: number): number {
  if (!Number.isFinite(value)) return min ?? 0;
  let next = value;
  if (typeof min === 'number' && Number.isFinite(min)) next = Math.max(min, next);
  if (typeof max === 'number' && Number.isFinite(max)) next = Math.min(max, next);
  return next;
}

// Extracts editable configuration from node.data for the JSON fallback editor when `field` is omitted.
export function editableJsonObject(data: Record<string, unknown>, defaultData?: Record<string, unknown>): Record<string, unknown> {
  const merged = { ...(defaultData ?? {}), ...data };
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(merged)) {
    if (k !== 'label' && k !== 'note') out[k] = v;
  }
  return out;
}

export type JsonParseResult =
  | { ok: true; patch: Record<string, unknown> }
  | { ok: false; error: string };

export function parseJsonPatch(raw: string, field?: string): JsonParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const detail = err instanceof Error ? err.message : '';
    return {
      ok: false,
      error: detail ? translate('calc.invalidJson', { message: detail }) : translate('calc.invalidJsonFallback'),
    };
  }
  if (field) {
    return { ok: true, patch: { [field]: parsed } };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, error: translate('calc.configMustBeObject') };
  }
  return { ok: true, patch: parsed as Record<string, unknown> };
}

// Resolves the declarative controls to render for a kind inside NodeShell.
// Falls back to a JSON configuration editor when no controls are declared and the kind has editable fields.
export function resolveDeclarativeControls(kind: KindSpec | undefined, data: Record<string, unknown>): NodeControlSpec[] {
  const declared = kind?.ui?.controls;
  if (declared && declared.length > 0) {
    const hasOutput = declared.some((c) => c.type === 'output');
    const shouldShowOutput =
      !hasOutput &&
      (kind?.ui?.showOutput === true ||
        (kind?.ui?.showOutput !== false && Boolean(kind?.output) && (kind.inputs.length > 0 || kind.variadic !== undefined)));
    return shouldShowOutput ? [...declared, { type: 'output', format: 'value' }] : declared;
  }

  const controls: NodeControlSpec[] = [];
  const editable = editableJsonObject(data, kind?.defaultData);
  if (Object.keys(editable).length > 0) {
    controls.push({ type: 'json', label: translate('calc.configJson') });
  }
  const hasOutput = Boolean(kind?.output) || kind?.ui?.showOutput === true;
  if (hasOutput && kind?.ui?.showOutput !== false) {
    controls.push({ type: 'output', format: 'value' });
  }
  return controls;
}
