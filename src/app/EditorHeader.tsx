import type { MouseEvent as ReactMouseEvent } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { McpIcon } from '../PlaybackIcons';
import { EXAMPLES } from '../examples';
import { graphName } from '../graph/name';
import { useI18n } from '../i18n';
import { MAIN_GRAPH } from '../project/useProject';
import type { AppRoute } from '../route';

interface EditorHeaderProps {
  hasProject: boolean;
  managedId: string | null;
  route: AppRoute;
  projectDisplayName: string | null;
  projectDisplayTitle: string | undefined;
  projectError: string | null;
  clearProjectError: () => void;
  secretCount: number;
  isLeaseReadOnly: boolean;
  hasInspectedRun: boolean;
  topologyUnlocked: boolean;
  setTopologyUnlocked: (next: boolean | ((cur: boolean) => boolean)) => void;
  mcpOpen: boolean;
  onOpenMcp: () => void;
  onOpenFileMenu: (event: ReactMouseEvent<HTMLButtonElement>) => void;
  onOpenSecrets: () => void;
  onOpenRename: () => void;
  onOpenCreate: (opts: { initialTemplate?: string; initialName?: string }) => void;
  onGoHome: () => void;
  graphTabs: readonly string[];
  availableGraphs: readonly string[];
  activeGraph: string | null;
  onSelectGraph: (graph: string) => void;
}

export function EditorHeader({
  hasProject,
  managedId,
  route,
  projectDisplayName,
  projectDisplayTitle,
  projectError,
  clearProjectError,
  secretCount,
  isLeaseReadOnly,
  hasInspectedRun,
  topologyUnlocked,
  setTopologyUnlocked,
  mcpOpen,
  onOpenMcp,
  onOpenFileMenu,
  onOpenSecrets,
  onOpenRename,
  onOpenCreate,
  onGoHome,
  graphTabs,
  availableGraphs,
  activeGraph,
  onSelectGraph,
}: EditorHeaderProps) {
  const { t } = useI18n();

  return (
    <header className="app-header">
      <div className="title-bar">
        <div className="title-left">
          <button type="button" className="app-title" aria-haspopup="menu" onClick={onOpenFileMenu}>
            work-graph
          </button>
          {projectDisplayName && (
            <>
              <span className="title-separator" aria-hidden="true">
                /
              </span>
              <DropdownMenu.Root modal={false}>
                <DropdownMenu.Trigger asChild>
                  <button type="button" className="project-menu-trigger" title={projectDisplayTitle}>
                    <span className="project-menu-name">{projectDisplayName}</span>
                    <svg
                      className="menu-chevron"
                      width="12"
                      height="12"
                      viewBox="0 0 12 12"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.6"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M3 4.5 6 7.5 9 4.5" />
                    </svg>
                  </button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content className="context-menu project-menu" side="bottom" align="start" sideOffset={6}>
                    {managedId ? (
                      <>
                        <DropdownMenu.Item
                          className="context-menu-item"
                          disabled={isLeaseReadOnly}
                          onSelect={onOpenSecrets}
                        >
                          <span>{t('menu.secrets')}</span>
                          <kbd>{secretCount}</kbd>
                        </DropdownMenu.Item>
                        <DropdownMenu.Item
                          className="context-menu-item"
                          disabled={isLeaseReadOnly}
                          onSelect={onOpenRename}
                        >
                          <span>{t('menu.renameProject')}</span>
                        </DropdownMenu.Item>
                        <DropdownMenu.Separator className="context-menu-separator" />
                        <DropdownMenu.Item
                          className="context-menu-item"
                          disabled={isLeaseReadOnly || hasInspectedRun}
                          onSelect={() => setTopologyUnlocked((v) => !v)}
                        >
                          <span>{t('menu.editTopology')}</span>
                          <kbd>{topologyUnlocked ? '✓' : t('menu.runModeBadge')}</kbd>
                        </DropdownMenu.Item>
                      </>
                    ) : route.kind === 'example' ? (
                      <>
                        <DropdownMenu.Item className="context-menu-item" disabled>
                          <span>{t('menu.secrets')}</span>
                          <kbd>{t('project.readOnly')}</kbd>
                        </DropdownMenu.Item>
                        <DropdownMenu.Item
                          className="context-menu-item"
                          onSelect={() => {
                            const ex = EXAMPLES.find((item) => item.folder === route.name);
                            onOpenCreate({ initialTemplate: route.name, initialName: ex?.label ?? route.name });
                          }}
                        >
                          <span>{t('project.fork')}</span>
                        </DropdownMenu.Item>
                      </>
                    ) : (
                      <>
                        <DropdownMenu.Item className="context-menu-item" disabled>
                          <span>{t('menu.secrets')}</span>
                          <kbd>{t('project.localFolder')}</kbd>
                        </DropdownMenu.Item>
                        <DropdownMenu.Item
                          className="context-menu-item"
                          disabled={hasInspectedRun}
                          onSelect={() => setTopologyUnlocked((v) => !v)}
                        >
                          <span>{t('menu.editTopology')}</span>
                          <kbd>{topologyUnlocked ? '✓' : t('menu.runModeBadge')}</kbd>
                        </DropdownMenu.Item>
                        <DropdownMenu.Item className="context-menu-item" onSelect={onGoHome}>
                          <span>{t('menu.home')}</span>
                        </DropdownMenu.Item>
                      </>
                    )}
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            </>
          )}
          {projectError && (
            <span className="project-error-badge" title={projectError} onClick={clearProjectError}>
              {projectError}
            </span>
          )}
        </div>
        <div className="title-right">
          <button
            type="button"
            className={`mcp-btn${mcpOpen ? ' active' : ''}`}
            onClick={onOpenMcp}
            title={t('mcp.buttonTitle')}
          >
            <McpIcon />
            <span>{t('mcp.button')}</span>
          </button>
        </div>
      </div>
      {hasProject && (
        <div className="file-bar">
          <nav className="file-panel" aria-label={t('app.graphFiles')}>
            {graphTabs.map((graph) => {
              const available = availableGraphs.includes(graph);
              const isMain = graph === MAIN_GRAPH;
              return (
                <button
                  key={graph}
                  type="button"
                  className={`file-tab${isMain ? ' pinned' : ''}`}
                  aria-pressed={activeGraph === graph}
                  disabled={!available}
                  title={graph}
                  onClick={() => {
                    if (available) onSelectGraph(graph);
                  }}
                >
                  {graphName(graph)}
                </button>
              );
            })}
          </nav>
        </div>
      )}
    </header>
  );
}
