import type { KindSpec } from '../../engine/registry';
import { kindOf } from '../../engine/registry';
import { AlertDialog, ConfirmDialog } from '../AlertDialog';
import { ContextMenu } from '../ContextMenu';
import { NoteDialog } from '../NoteNode';
import { PreviewDialog } from '../PreviewDialog';
import { CodeDialog } from '../calc/CodeDialog';
import type { CalcValue, ExecData } from '../calc/calc';
import type { GraphDocument } from '../graph/store';
import { useI18n } from '../i18n';

type GraphNode = GraphDocument['nodes'][number];
import { nodeDisplayTitle } from '../i18n/kinds';
import { isPreviewFormat } from '../preview';
import { McpDialog } from '../project/McpDialog';
import { CreateProjectDialog, RenameProjectDialog } from '../project/ProjectDialog';
import { SecretsDialog } from '../project/SecretsDialog';
import { deleteGlobalSecret, setGlobalSecrets } from '../project/api';
import type { ActiveRunState, MenuState } from './editorUtils';

interface EditorDialogsProps {
  menu: MenuState | null;
  onCloseMenu: () => void;
  createDialog: { initialTemplate?: string; initialName?: string } | null;
  onCreateProject: (opts: { name: string; template?: string }) => Promise<void>;
  onCloseCreateDialog: () => void;
  globalSecretsOpen: boolean;
  globalSecretKeys: readonly string[];
  onGlobalSecretKeysChange: (keys: string[]) => void;
  onCloseGlobalSecrets: () => void;
  secretsOpen: boolean;
  managedId: string | null;
  isLeaseReadOnly: boolean;
  projectDisplayName: string | null;
  projectSecretKeys: readonly string[];
  onSetProjectSecret: (key: string, value: string) => Promise<void>;
  onDeleteProjectSecret: (key: string) => Promise<void>;
  onCloseSecrets: () => void;
  onInvalidateCachedRun: () => void;
  renameDialogOpen: boolean;
  onRenameProject: (name: string) => Promise<void>;
  onCloseRenameDialog: () => void;
  mcpOpen: boolean;
  onCloseMcp: () => void;
  isLeaseHolder: boolean;
  pendingLeaseRequest: { clientId: string; label: string } | null;
  myClientId: string;
  onRespondLease: (requesterId: string, accept: boolean) => void;
  codeNode: GraphNode | undefined;
  noteNode: GraphNode | undefined;
  previewNode: GraphNode | undefined;
  topologyReadOnly: boolean;
  effectiveReadOnly: boolean;
  kinds: readonly KindSpec[];
  shownValues: Record<string, CalcValue>;
  onUpdateNode: (id: string, patch: Record<string, unknown>) => void;
  onCloseCodeNode: () => void;
  onCloseNoteNode: () => void;
  onClosePreviewNode: () => void;
  alertText: string | null;
  onCloseAlert: () => void;
  confirmReset: boolean;
  activeRun: ActiveRunState | null;
  onPerformReset: () => void;
  onCancelReset: () => void;
}

export function EditorDialogs({
  menu,
  onCloseMenu,
  createDialog,
  onCreateProject,
  onCloseCreateDialog,
  globalSecretsOpen,
  globalSecretKeys,
  onGlobalSecretKeysChange,
  onCloseGlobalSecrets,
  secretsOpen,
  managedId,
  isLeaseReadOnly,
  projectDisplayName,
  projectSecretKeys,
  onSetProjectSecret,
  onDeleteProjectSecret,
  onCloseSecrets,
  onInvalidateCachedRun,
  renameDialogOpen,
  onRenameProject,
  onCloseRenameDialog,
  mcpOpen,
  onCloseMcp,
  isLeaseHolder,
  pendingLeaseRequest,
  myClientId,
  onRespondLease,
  codeNode,
  noteNode,
  previewNode,
  topologyReadOnly,
  effectiveReadOnly,
  kinds,
  shownValues,
  onUpdateNode,
  onCloseCodeNode,
  onCloseNoteNode,
  onClosePreviewNode,
  alertText,
  onCloseAlert,
  confirmReset,
  activeRun,
  onPerformReset,
  onCancelReset,
}: EditorDialogsProps) {
  const { t } = useI18n();

  const previewFormat =
    previewNode && isPreviewFormat((previewNode.data as { format?: unknown }).format)
      ? (previewNode.data as { format: 'markdown' | 'text' | 'html' }).format
      : 'markdown';
  const previewLabel = previewNode
    ? typeof (previewNode.data as { label?: unknown }).label === 'string'
      ? (previewNode.data as { label: string }).label
      : t('kind.preview')
    : '';

  return (
    <>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={onCloseMenu} />}
      {createDialog && (
        <CreateProjectDialog
          initialTemplate={createDialog.initialTemplate}
          initialName={createDialog.initialName}
          onCreate={onCreateProject}
          onClose={onCloseCreateDialog}
        />
      )}
      {globalSecretsOpen && (
        <SecretsDialog
          scope="global"
          keys={[...globalSecretKeys]}
          onSave={async (key, value) => {
            const res = await setGlobalSecrets({ [key]: value });
            onGlobalSecretKeysChange(res.keys);
            onInvalidateCachedRun();
          }}
          onDelete={async (key) => {
            const res = await deleteGlobalSecret(key);
            onGlobalSecretKeysChange(res.keys);
            onInvalidateCachedRun();
          }}
          onClose={onCloseGlobalSecrets}
        />
      )}
      {secretsOpen && managedId && !isLeaseReadOnly && (
        <SecretsDialog
          scope="project"
          scopeLabel={projectDisplayName ?? managedId}
          keys={[...projectSecretKeys]}
          onSave={async (key, value) => {
            await onSetProjectSecret(key, value);
            onInvalidateCachedRun();
          }}
          onDelete={async (key) => {
            await onDeleteProjectSecret(key);
            onInvalidateCachedRun();
          }}
          onClose={onCloseSecrets}
        />
      )}
      {renameDialogOpen && managedId && !isLeaseReadOnly && (
        <RenameProjectDialog
          currentName={projectDisplayName ?? managedId}
          onRename={onRenameProject}
          onClose={onCloseRenameDialog}
        />
      )}
      {mcpOpen && <McpDialog projectId={managedId} projectName={projectDisplayName} onClose={onCloseMcp} />}
      {managedId && isLeaseHolder && pendingLeaseRequest && pendingLeaseRequest.clientId !== myClientId && (
        <ConfirmDialog
          message={t('lease.handoverPrompt', { label: pendingLeaseRequest.label })}
          confirmLabel={t('lease.accept')}
          cancelLabel={t('lease.reject')}
          onConfirm={() => onRespondLease(pendingLeaseRequest.clientId, true)}
          onCancel={() => onRespondLease(pendingLeaseRequest.clientId, false)}
        />
      )}
      {codeNode && !topologyReadOnly && (
        <CodeDialog
          code={(codeNode.data as Partial<ExecData>).code ?? ''}
          output={shownValues[codeNode.id]}
          onChange={(code) => onUpdateNode(codeNode.id, { code })}
          onClose={onCloseCodeNode}
        />
      )}
      {noteNode && !effectiveReadOnly && (
        <NoteDialog
          title={nodeDisplayTitle(kindOf(kinds, noteNode.type), noteNode.data as Record<string, unknown>, noteNode.id)}
          note={
            typeof (noteNode.data as { note?: unknown }).note === 'string'
              ? (noteNode.data as { note: string }).note
              : ''
          }
          onSave={(note) => onUpdateNode(noteNode.id, { note })}
          onClose={onCloseNoteNode}
        />
      )}
      {previewNode && (
        <PreviewDialog
          label={previewLabel}
          value={shownValues[previewNode.id]}
          format={previewFormat}
          onClose={onClosePreviewNode}
        />
      )}
      {alertText !== null && <AlertDialog message={alertText} onClose={onCloseAlert} />}
      {confirmReset && (
        <ConfirmDialog
          message={activeRun ? t('app.resetRunning') : t('app.resetIdle')}
          confirmLabel={t('app.clearResults')}
          cancelLabel={t('common.cancel')}
          onConfirm={onPerformReset}
          onCancel={onCancelReset}
        />
      )}
    </>
  );
}
