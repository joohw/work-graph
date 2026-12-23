import { SYSTEM_KINDS, type KindSpec } from '../engine/registry';
import { KINDS as CELLULAR_AUTOMATON_ART } from './cellular-automaton-art/kinds';
import { KINDS as GEO_WORKFLOW } from './geo-workflow/kinds';
import { KINDS as LLM_BENCHMARK } from './llm-benchmark/kinds';
import { KINDS as MATRIX_NETWORK } from './matrix-network/kinds';
import { KINDS as MNIST } from './mnist/kinds';
import { KINDS as NEURAL_NETWORK } from './neural-network/kinds';

// The kinds of each use case, by the name of its folder under examples/. A use case's kinds are its own: a project
// has the system kinds plus the kinds of the use case its folder is, and no other use case's.
const USECASE_KINDS: Record<string, readonly KindSpec[]> = {
  'cellular-automaton-art': CELLULAR_AUTOMATON_ART,
  'geo-workflow': GEO_WORKFLOW,
  'llm-benchmark': LLM_BENCHMARK,
  'matrix-network': MATRIX_NETWORK,
  mnist: MNIST,
  'neural-network': NEURAL_NETWORK,
};

export function isUsecase(name: string): boolean {
  return Object.hasOwn(USECASE_KINDS, name);
}

// The node kinds of a project: the system kinds, plus those of its use case when its folder is one.
export function kindsOf(usecase: string | null): KindSpec[] {
  return [...SYSTEM_KINDS, ...(usecase !== null && isUsecase(usecase) ? USECASE_KINDS[usecase] : [])];
}

// Every kind of every use case, once per type. Use cases keep copies of shared kinds, which are the same kind.
export function allKinds(): KindSpec[] {
  const byType = new Map<string, KindSpec>();
  for (const kind of [...SYSTEM_KINDS, ...Object.values(USECASE_KINDS).flat()]) {
    if (!byType.has(kind.type)) byType.set(kind.type, kind);
  }
  return [...byType.values()];
}
