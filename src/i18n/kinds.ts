import type { KindSpec } from '../../engine/registry';
import { getLocale, translate, type Locale, type MessageKey } from './index';

// The system kinds live in the engine, whose labels are part of the graph world (documentation, MCP). Their display
// names are translated here, keyed by the stable kind type. Kinds of examples and projects keep their authored label.
const SYSTEM_KIND_KEYS: Record<string, MessageKey> = {
  boundaryIn: 'kind.boundaryIn',
  boundaryOut: 'kind.boundaryOut',
  calcNumber: 'kind.calcNumber',
  calcText: 'kind.calcText',
  calcDelay: 'kind.calcDelay',
  calcExec: 'kind.calcExec',
  httpRequest: 'kind.httpRequest',
  preview: 'kind.preview',
  graphRef: 'kind.graphRef',
  calcTestInput: 'kind.calcTestInput',
  cluster: 'kind.cluster',
  triggerTimer: 'kind.triggerTimer',
  triggerWebhook: 'kind.triggerWebhook',
  triggerExit: 'kind.triggerExit',
};

type LabelKind = Pick<KindSpec, 'type' | 'label'> & { defaultData?: Record<string, unknown> };

export function localizedKindLabel(
  kind: Pick<KindSpec, 'type' | 'label'> | undefined,
  locale: Locale = getLocale(),
): string {
  const key = kind ? SYSTEM_KIND_KEYS[kind.type] : undefined;
  if (key) return translate(key, undefined, locale);
  return kind?.label ?? '';
}

// A saved `data.label` that is just the kind's own name (in either language) is not a user-given name: the node keeps
// following the active language. Any other label is authored content and is shown untouched.
export function isDefaultKindLabel(kind: LabelKind | undefined, text: string): boolean {
  if (!kind) return false;
  const key = SYSTEM_KIND_KEYS[kind.type];
  if (!key) return false;
  if (kind.label === text) return true;
  if (typeof kind.defaultData?.label === 'string' && kind.defaultData.label === text) return true;
  return translate(key, undefined, 'zh') === text || translate(key, undefined, 'en') === text;
}

export function customNodeLabel(
  kind: LabelKind | undefined,
  data: Record<string, unknown> | undefined,
): string | undefined {
  const raw = data?.label;
  if (typeof raw !== 'string') return undefined;
  const label = raw.trim();
  if (!label) return undefined;
  if (isDefaultKindLabel(kind, label)) return undefined;
  return label;
}

// The title a node shows: its authored label if it has one, otherwise the kind's display name in the active language.
export function nodeDisplayTitle(
  kind: LabelKind | undefined,
  data: Record<string, unknown> | undefined,
  fallback?: string,
  locale: Locale = getLocale(),
): string {
  const custom = customNodeLabel(kind, data);
  if (custom) return custom;
  const kindLabel = localizedKindLabel(kind, locale);
  if (kindLabel) return kindLabel;
  return fallback || kind?.type || '';
}

// Title of a built-in kind by its type, without needing a KindSpec (used for port hover labels and test bindings).
export function systemKindTitle(type: string, locale: Locale = getLocale()): string | undefined {
  const key = SYSTEM_KIND_KEYS[type];
  return key ? translate(key, undefined, locale) : undefined;
}
