import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createProject,
  deleteManagedProject,
  examplePath,
  listProjects,
  type ProjectMeta,
  type ProjectState,
} from '../project/api';
import { formatRoute, parseRoute, projectRouteKey, sameRoute, type AppRoute } from '../route';

interface UseAppRouteOptions {
  openProjectById: (id: string, options?: { keepActive?: boolean }) => Promise<ProjectState>;
  openProjectByPath: (path: string, options?: { keepActive?: boolean }) => Promise<ProjectState>;
  closeProjectState: () => Promise<void>;
  onRouteChanging?: () => void;
}

export function useAppRoute({
  openProjectById,
  openProjectByPath,
  closeProjectState,
  onRouteChanging,
}: UseAppRouteOptions) {
  const [route, setRoute] = useState<AppRoute>(() => parseRoute(window.location.pathname, window.location.search));
  const routeRef = useRef(route);
  routeRef.current = route;
  const routeProjectKey = useMemo(() => projectRouteKey(route), [route]);
  const routeRunId = route.kind === 'home' ? undefined : route.runId;
  const [routeBusy, setRouteBusy] = useState(false);
  const [routeError, setRouteError] = useState<string | null>(null);
  const [projectsList, setProjectsList] = useState<ProjectMeta[]>([]);
  const [recentProjects, setRecentProjects] = useState<ProjectMeta[]>([]);
  const skipRouteLoadRef = useRef<string | null>(null);
  const onRouteChangingRef = useRef(onRouteChanging);
  onRouteChangingRef.current = onRouteChanging;

  const refreshProjectsList = useCallback(async () => {
    try {
      const res = await listProjects();
      setProjectsList(res.projects);
      setRecentProjects(res.recent);
    } catch {
      // Keep existing list if backend is temporarily unreachable.
    }
  }, []);

  const navigate = useCallback((next: AppRoute) => {
    setRouteError(null);
    const targetUrl = formatRoute(next);
    const current = parseRoute(window.location.pathname, window.location.search);
    if (!sameRoute(current, next)) {
      window.history.pushState(null, '', targetUrl);
    }
    setRoute(next);
  }, []);

  useEffect(() => {
    const onPopState = () => {
      setRouteError(null);
      setRoute(parseRoute(window.location.pathname, window.location.search));
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const currentRoute = routeRef.current;
    const sync = async () => {
      if (currentRoute.kind === 'home') {
        setRouteBusy(false);
        onRouteChangingRef.current?.();
        await closeProjectState();
        if (!cancelled) await refreshProjectsList();
        return;
      }
      if (currentRoute.kind === 'managed' && skipRouteLoadRef.current === `managed:${currentRoute.id}`) {
        skipRouteLoadRef.current = null;
        return;
      }
      if (currentRoute.kind === 'project' && skipRouteLoadRef.current === `path:${currentRoute.path}`) {
        skipRouteLoadRef.current = null;
        return;
      }
      setRouteBusy(true);
      setRouteError(null);
      onRouteChangingRef.current?.();
      try {
        if (currentRoute.kind === 'managed') {
          await openProjectById(currentRoute.id, { keepActive: true });
        } else {
          const targetPath =
            currentRoute.kind === 'example' ? (await examplePath(currentRoute.name)).path : currentRoute.path;
          if (cancelled) return;
          await openProjectByPath(targetPath, { keepActive: true });
        }
      } catch (err) {
        if (cancelled) return;
        await closeProjectState();
        if (!cancelled) {
          setRouteError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) setRouteBusy(false);
      }
    };
    void sync();
    return () => {
      cancelled = true;
    };
  }, [routeProjectKey, openProjectById, openProjectByPath, closeProjectState, refreshProjectsList]);

  const openManagedProject = useCallback(
    (id: string) => {
      navigate({ kind: 'managed', id });
    },
    [navigate],
  );

  const handleCreateProject = useCallback(
    async (input: { id?: string; name: string; template?: string }) => {
      const res = await createProject(input);
      await openProjectById(res.project.id, { keepActive: true });
      skipRouteLoadRef.current = `managed:${res.project.id}`;
      navigate({ kind: 'managed', id: res.project.id });
    },
    [openProjectById, navigate],
  );

  const handleDeleteProject = useCallback(
    async (id: string) => {
      await deleteManagedProject(id);
      await refreshProjectsList();
    },
    [refreshProjectsList],
  );

  const goHome = useCallback(() => {
    navigate({ kind: 'home' });
  }, [navigate]);

  const openExample = useCallback(
    (folder: string) => {
      navigate({ kind: 'example', name: folder });
    },
    [navigate],
  );

  return {
    route,
    routeRef,
    routeRunId,
    routeBusy,
    routeError,
    setRouteError,
    projectsList,
    recentProjects,
    navigate,
    openManagedProject,
    handleCreateProject,
    handleDeleteProject,
    goHome,
    openExample,
  };
}
