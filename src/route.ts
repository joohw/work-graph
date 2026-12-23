export type AppRoute =
  | { kind: 'home' }
  | { kind: 'managed'; id: string; runId?: string }
  | { kind: 'example'; name: string; runId?: string }
  | { kind: 'project'; path: string; runId?: string };

const PROJECT_RUN_PATH_RE = /^\/projects\/([^/]+)\/runs\/([^/]+)\/?$/;
const PROJECT_PATH_RE = /^\/projects\/([^/]+)\/?$/;
const EXAMPLE_RUN_PATH_RE = /^\/examples\/([^/]+)\/runs\/([^/]+)\/?$/;
const EXAMPLE_PATH_RE = /^\/examples\/([^/]+)\/?$/;

function decodeSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw).trim();
    return decoded || null;
  } catch {
    return null;
  }
}

export function parseRoute(pathname: string, search: string): AppRoute {
  const params = new URLSearchParams(search);
  const project = params.get('project')?.trim();
  const queryRun = params.get('run')?.trim() || undefined;
  if (project) {
    return { kind: 'project', path: project, ...(queryRun ? { runId: queryRun } : {}) };
  }
  const managedRunMatch = PROJECT_RUN_PATH_RE.exec(pathname);
  if (managedRunMatch) {
    const id = decodeSegment(managedRunMatch[1]);
    const runId = decodeSegment(managedRunMatch[2]);
    if (id && runId) return { kind: 'managed', id, runId };
  }
  const managedMatch = PROJECT_PATH_RE.exec(pathname);
  if (managedMatch) {
    const id = decodeSegment(managedMatch[1]);
    if (id) return { kind: 'managed', id };
  }
  const exampleRunMatch = EXAMPLE_RUN_PATH_RE.exec(pathname);
  if (exampleRunMatch) {
    const name = decodeSegment(exampleRunMatch[1]);
    const runId = decodeSegment(exampleRunMatch[2]);
    if (name && runId) return { kind: 'example', name, runId };
  }
  const match = EXAMPLE_PATH_RE.exec(pathname);
  if (match) {
    const name = decodeSegment(match[1]);
    if (name) return { kind: 'example', name };
  }
  return { kind: 'home' };
}

export function formatRoute(route: AppRoute): string {
  switch (route.kind) {
    case 'home':
      return '/';
    case 'managed':
      return route.runId
        ? `/projects/${encodeURIComponent(route.id)}/runs/${encodeURIComponent(route.runId)}`
        : `/projects/${encodeURIComponent(route.id)}`;
    case 'example':
      return route.runId
        ? `/examples/${encodeURIComponent(route.name)}/runs/${encodeURIComponent(route.runId)}`
        : `/examples/${encodeURIComponent(route.name)}`;
    case 'project':
      return route.runId
        ? `/?project=${encodeURIComponent(route.path)}&run=${encodeURIComponent(route.runId)}`
        : `/?project=${encodeURIComponent(route.path)}`;
  }
}

export function sameRoute(a: AppRoute, b: AppRoute): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'home') return true;
  if (a.kind === 'managed' && b.kind === 'managed') return a.id === b.id && a.runId === b.runId;
  if (a.kind === 'example' && b.kind === 'example') return a.name === b.name && a.runId === b.runId;
  if (a.kind === 'project' && b.kind === 'project') return a.path === b.path && a.runId === b.runId;
  return false;
}

export function projectRouteKey(route: AppRoute): string {
  switch (route.kind) {
    case 'home':
      return 'home';
    case 'managed':
      return `managed:${route.id}`;
    case 'example':
      return `example:${route.name}`;
    case 'project':
      return `project:${route.path}`;
  }
}

export function withRunRoute(route: AppRoute, runId: string): AppRoute {
  if (route.kind === 'home') return route;
  return { ...route, runId };
}

export function withoutRunRoute(route: AppRoute): AppRoute {
  switch (route.kind) {
    case 'home':
      return route;
    case 'managed':
      return { kind: 'managed', id: route.id };
    case 'example':
      return { kind: 'example', name: route.name };
    case 'project':
      return { kind: 'project', path: route.path };
  }
}
