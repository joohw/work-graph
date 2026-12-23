import { useState } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { ConfirmDialog } from './AlertDialog';
import { EXAMPLES } from './examples';
import { useI18n } from './i18n';
import type { ProjectMeta } from './project/api';

interface HomePageProps {
  loading: boolean;
  projects: ProjectMeta[];
  recentProjects: ProjectMeta[];
  error: string | null;
  onNewProject: (template?: string, defaultName?: string) => void;
  onOpenProject: (id: string) => void;
  onDeleteProject: (id: string) => Promise<void>;
  onOpenExample: (folder: string) => void;
  onClearError: () => void;
}

export function HomePage({
  loading,
  projects,
  recentProjects,
  error,
  onNewProject,
  onOpenProject,
  onDeleteProject,
  onOpenExample,
  onClearError,
}: HomePageProps) {
  const { t } = useI18n();
  const [confirmDelete, setConfirmDelete] = useState<ProjectMeta | null>(null);
  const [deleting, setDeleting] = useState(false);

  const handleConfirmDelete = async () => {
    if (!confirmDelete || deleting) return;
    setDeleting(true);
    try {
      await onDeleteProject(confirmDelete.id);
      setConfirmDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <main className="home-page">
      <div className="home-shell">
        <section className="home-hero">
          <h1 className="home-heading">work-graph</h1>
          <p className="home-subtitle">{t('home.subtitle')}</p>
          <div className="home-actions">
            <button type="button" className="home-primary-btn" onClick={() => onNewProject()} disabled={loading}>
              {t('home.newProject')}
            </button>
          </div>
          {error && (
            <div className="home-error" role="alert">
              <span>{error}</span>
              <button
                type="button"
                className="home-error-close"
                onClick={onClearError}
                aria-label={t('home.dismissError')}
              >
                ×
              </button>
            </div>
          )}
        </section>

        {recentProjects.length > 0 && (
          <section className="home-section" aria-label={t('home.recent')}>
            <div className="home-section-head">
              <h2>{t('home.recent')}</h2>
              {loading && <span>{t('home.opening')}</span>}
            </div>
            <div className="home-grid">
              {recentProjects.map((proj) => (
                <button
                  key={`recent-${proj.id}`}
                  type="button"
                  className="home-card"
                  disabled={loading}
                  onClick={() => onOpenProject(proj.id)}
                >
                  <div className="home-card-top">
                    <strong>{proj.name}</strong>
                    <span className="home-card-route">/projects/{proj.id}</span>
                  </div>
                  {proj.template && (
                    <p className="home-card-desc">{t('home.templateTag', { template: proj.template })}</p>
                  )}
                </button>
              ))}
            </div>
          </section>
        )}

        <section className="home-section" aria-label={t('home.projects')}>
          <div className="home-section-head">
            <h2>{t('home.projects')}</h2>
            {loading && <span>{t('home.opening')}</span>}
          </div>
          {projects.length === 0 ? (
            <p className="home-empty">{t('home.noProjects')}</p>
          ) : (
            <div className="home-grid">
              {projects.map((proj) => (
                <div key={proj.id} className="home-card home-project-card">
                  <button
                    type="button"
                    className="home-card-main"
                    disabled={loading}
                    onClick={() => onOpenProject(proj.id)}
                  >
                    <div className="home-card-top home-card-top-with-more">
                      <strong>{proj.name}</strong>
                      <span className="home-card-route">/projects/{proj.id}</span>
                    </div>
                    {proj.template && (
                      <p className="home-card-desc">{t('home.templateTag', { template: proj.template })}</p>
                    )}
                  </button>
                  <DropdownMenu.Root modal={false}>
                    <DropdownMenu.Trigger asChild>
                      <button
                        type="button"
                        className="home-card-more"
                        disabled={loading || deleting}
                        aria-label={t('home.moreActions')}
                        title={t('home.moreActions')}
                      >
                        <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                          <circle cx="3.5" cy="8" r="1.25" />
                          <circle cx="8" cy="8" r="1.25" />
                          <circle cx="12.5" cy="8" r="1.25" />
                        </svg>
                      </button>
                    </DropdownMenu.Trigger>
                    <DropdownMenu.Portal>
                      <DropdownMenu.Content className="context-menu" side="bottom" align="end" sideOffset={4}>
                        <DropdownMenu.Item
                          className="context-menu-item context-menu-danger"
                          onSelect={() => setConfirmDelete(proj)}
                        >
                          <span>{t('home.deleteProject')}</span>
                        </DropdownMenu.Item>
                      </DropdownMenu.Content>
                    </DropdownMenu.Portal>
                  </DropdownMenu.Root>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="home-section" aria-label={t('home.examples')}>
          <div className="home-section-head">
            <h2>{t('home.examples')}</h2>
            {loading && <span>{t('home.opening')}</span>}
          </div>
          <div className="home-grid">
            {EXAMPLES.map((ex) => (
              <button
                key={ex.folder}
                type="button"
                className="home-card"
                disabled={loading}
                onClick={() => onOpenExample(ex.folder)}
              >
                <div className="home-card-top">
                  <strong>{ex.label}</strong>
                  <span className="home-card-route">/examples/{ex.folder}</span>
                </div>
                <p className="home-card-desc">{ex.summary || t('home.openExample', { folder: ex.folder })}</p>
              </button>
            ))}
          </div>
        </section>
      </div>

      {confirmDelete && (
        <ConfirmDialog
          message={t('home.deleteConfirm', { name: confirmDelete.name, id: confirmDelete.id })}
          confirmLabel={t('home.deleteProject')}
          cancelLabel={t('common.cancel')}
          onConfirm={() => void handleConfirmDelete()}
          onCancel={() => setConfirmDelete(null)}
        />
      )}
    </main>
  );
}
