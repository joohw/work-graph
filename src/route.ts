export type AppRoute =
  | { kind: 'home' }
  | { kind: 'example'; name: string }
  | { kind: 'project'; path: string };

const EXAMPLE_PATH_RE = /^\/examples\/([^/]+)\/?$/;

export function parseRoute(pathname: string, search: string): AppRoute {
  const params = new URLSearchParams(search);
  const project = params.get('project')?.trim();
  if (project) {
    return { kind: 'project', path: project };
  }
  const match = EXAMPLE_PATH_RE.exec(pathname);
  if (match) {
    try {
      const name = decodeURIComponent(match[1]).trim();
      if (name) return { kind: 'example', name };
    } catch {
      return { kind: 'home' };
    }
  }
  return { kind: 'home' };
}

export function formatRoute(route: AppRoute): string {
  switch (route.kind) {
    case 'home':
      return '/';
    case 'example':
      return `/examples/${encodeURIComponent(route.name)}`;
    case 'project':
      return `/?project=${encodeURIComponent(route.path)}`;
  }
}

export function sameRoute(a: AppRoute, b: AppRoute): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'home') return true;
  if (a.kind === 'example' && b.kind === 'example') return a.name === b.name;
  if (a.kind === 'project' && b.kind === 'project') return a.path === b.path;
  return false;
}
