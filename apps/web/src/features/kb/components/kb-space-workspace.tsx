import { useCallback, useEffect, useState } from 'react';
import { ErrorCode, ui, type KbTreeItem } from '@nodus/contracts';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { toast } from 'sonner';

import { ApiError } from '../../../shared/api-client.js';
import {
  useCreateKbPage,
  useKbPage,
  useKbPageFiles,
  useKbPageLifecycle,
  useKbSpace,
  useKbTree,
  useMoveKbPage,
  useUpdateKbPage,
} from '../api/kb-queries.js';
import { pickDefaultKbPageId } from '../lib/kb-tree-utils.js';
import { KbArticleHeader } from './kb-article-header.js';
import { KbEditor, type KbVersionConflictInfo } from './kb-editor.js';
import { KbRightPanel } from './kb-right-panel.js';
import { KbSpaceDialog } from './kb-space-dialog.js';
import {
  KbCreateNodeDialog,
  KbPageReaderBody,
  KbReadOnlyBanner,
  KbSpaceOverview,
  KbSpaceSidebarHeader,
} from './kb-space-overview.js';
import { KbTree } from './kb-tree.js';

const t = ui.kb;

/** Параметры универсальной рабочей зоны базы знаний (`KbSpaceWorkspace`). */
export interface KbSpaceWorkspaceProps {
  spaceId: string;
  selectedPageId: string | null;
  onSelectPage: (pageId: string | null) => void;
  embedded?: boolean;
  /** Выпадающий переключатель баз знаний для шапки левой панели (на основном экране `/kb`). */
  spaceSwitcher?: React.ReactNode;
  headerExtra?: React.ReactNode;
}

/**
 * Универсальная рабочая зона одной базы знаний (#1208):
 * работает и на основном экране `/kb`, и в `embedded`-режиме вкладки «База знаний» проекта.
 * Объединяет дерево слева, обзор базы / безопасный ридер / Tiptap-редактор в центре
 * и выдвижную правую панель оглавления и версий.
 */
export function KbSpaceWorkspace({
  spaceId,
  selectedPageId,
  onSelectPage,
  embedded = false,
  spaceSwitcher,
  headerExtra,
}: KbSpaceWorkspaceProps) {
  const [includeArchived, setIncludeArchived] = useState(false);
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [conflict, setConflict] = useState<KbVersionConflictInfo | null>(null);
  const [rightOpen, setRightOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1280 && !embedded : false,
  );
  const [rightTab, setRightTab] = useState<'toc' | 'revisions'>('toc');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [createDialog, setCreateDialog] = useState<{
    kind: 'folder' | 'page';
    parentId: string | null;
  } | null>(null);
  const [newNodeTitle, setNewNodeTitle] = useState('');

  const { data: space } = useKbSpace(spaceId);
  const { data: tree, isLoading: treeLoading } = useKbTree(spaceId, includeArchived);
  const { data: page, isLoading: pageLoading, refetch: refetchPage } = useKbPage(selectedPageId);

  const createPage = useCreateKbPage(spaceId);
  const updatePage = useUpdateKbPage(spaceId, { silentConflict: true });
  const movePage = useMoveKbPage(spaceId);
  const lifecycle = useKbPageLifecycle(spaceId);
  const pageFiles = useKbPageFiles(selectedPageId ?? '');

  // Если статья ещё не выбрана, автоматически открываем закреплённую или первую в дереве.
  useEffect(() => {
    if (!selectedPageId && tree && tree.items.length > 0) {
      const def = pickDefaultKbPageId(tree.items);
      if (def) onSelectPage(def);
    }
  }, [onSelectPage, selectedPageId, tree]);

  const guardSelectPage = useCallback(
    (nextId: string | null) => {
      if (editing && dirty && !window.confirm(t.unsavedConfirm)) return;
      setEditing(false);
      setDirty(false);
      setConflict(null);
      onSelectPage(nextId);
    },
    [dirty, editing, onSelectPage],
  );

  const handleCreateSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!createDialog || !newNodeTitle.trim()) return;
    const created = await createPage.mutateAsync({
      kind: createDialog.kind,
      parentId: createDialog.parentId,
      title: newNodeTitle.trim(),
      contentMarkdown: '',
      status: 'published',
      isPinned: false,
    });
    setCreateDialog(null);
    setNewNodeTitle('');
    onSelectPage(created.id);
    if (created.kind === 'page') setEditing(true);
  };

  const handleSaveEditor = async (payload: {
    title: string;
    contentMarkdown: string;
    changeNote: string | null;
    forceOverwrite?: boolean;
  }) => {
    if (!page) return;
    try {
      await updatePage.mutateAsync({
        pageId: page.id,
        input: {
          title: payload.title,
          contentMarkdown: payload.contentMarkdown,
          changeNote: payload.changeNote,
          ...(payload.forceOverwrite ? {} : { expectedVersion: page.version }),
        },
      });
      setConflict(null);
      setDirty(false);
      setEditing(false);
      toast.success(t.saved);
    } catch (error) {
      if (error instanceof ApiError && error.code === ErrorCode.KB_VERSION_CONFLICT) {
        setConflict({
          currentVersion: Number(error.details?.currentVersion ?? page.version + 1),
          updatedBy: typeof error.details?.updatedBy === 'string' ? error.details.updatedBy : null,
        });
      }
    }
  };

  const handleArchiveItem = async (item: Pick<KbTreeItem, 'id' | 'kind'>) => {
    const body = item.kind === 'folder' ? t.archiveFolderConfirmBody : t.archivePageConfirmBody;
    if (!window.confirm(`${t.archiveConfirmTitle}\n\n${body}`)) return;
    await lifecycle.archive.mutateAsync(item.id);
    if (selectedPageId === item.id) setEditing(false);
  };

  const handleDeleteItem = async (item: Pick<KbTreeItem, 'id'>) => {
    if (!window.confirm(`${t.deleteConfirmTitle}\n\n${t.deleteConfirmBody}`)) return;
    await lifecycle.remove.mutateAsync(item.id);
    if (selectedPageId === item.id) {
      setEditing(false);
      onSelectPage(null);
    }
  };

  const canEdit = Boolean(space?.access.canEdit);
  const treeItems = tree?.items ?? [];

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
      <div
        className={`flex h-full shrink-0 flex-col border-r border-border ${embedded ? 'w-56' : 'w-68'}`}
      >
        <KbSpaceSidebarHeader
          space={space}
          spaceSwitcher={spaceSwitcher}
          headerExtra={headerExtra}
          onOpenSettings={() => setSettingsOpen(true)}
        />

        <div className="min-h-0 flex-1">
          {treeLoading ? (
            <div className="space-y-2 p-3">
              <Skeleton className="h-8 w-full" />
              <Skeleton className="h-6 w-4/5" />
              <Skeleton className="h-6 w-3/4" />
            </div>
          ) : (
            <KbTree
              spaceId={spaceId}
              items={treeItems}
              selectedPageId={selectedPageId}
              canEdit={canEdit}
              includeArchived={includeArchived}
              onToggleArchived={setIncludeArchived}
              onSelectPage={guardSelectPage}
              onCreateNode={(kind, parentId) => {
                setCreateDialog({ kind, parentId });
                setNewNodeTitle('');
              }}
              onTogglePin={(item) =>
                updatePage.mutate({ pageId: item.id, input: { isPinned: !item.isPinned } })
              }
              onArchive={(item) => void handleArchiveItem(item)}
              onRestore={(item) => lifecycle.restore.mutate(item.id)}
              onDelete={(item) => void handleDeleteItem(item)}
              onMove={(pageId, parentId, position) =>
                movePage.mutate({ pageId, input: { parentId, position } })
              }
            />
          )}
        </div>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
        <KbReadOnlyBanner reason={space?.access.readOnlyReason} />

        {selectedPageId && pageLoading ? (
          <div className="mx-auto w-full max-w-3xl space-y-4 p-8">
            <Skeleton className="h-8 w-2/3" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
          </div>
        ) : page ? (
          <>
            <KbArticleHeader
              page={page}
              editing={editing}
              rightOpen={rightOpen}
              rightTab={rightTab}
              onSelectBreadcrumb={guardSelectPage}
              onStartEdit={() => {
                setConflict(null);
                setEditing(true);
              }}
              onPublishToggle={() =>
                updatePage.mutate({
                  pageId: page.id,
                  input: { status: page.status === 'published' ? 'draft' : 'published' },
                })
              }
              onTogglePin={() =>
                updatePage.mutate({ pageId: page.id, input: { isPinned: !page.isPinned } })
              }
              onToggleRightPanel={(tab) => {
                if (rightOpen && rightTab === tab) {
                  setRightOpen(false);
                } else {
                  setRightTab(tab);
                  setRightOpen(true);
                }
              }}
              onArchive={() => void handleArchiveItem(page)}
              onRestore={() => lifecycle.restore.mutate(page.id)}
              onDelete={() => void handleDeleteItem(page)}
              onOpenSpaceSettings={() => setSettingsOpen(true)}
            />

            <div className="flex min-h-0 flex-1 overflow-hidden">
              {editing ? (
                <KbEditor
                  key={`${page.id}-v${page.version}`}
                  initialTitle={page.title}
                  initialMarkdown={page.contentMarkdown}
                  attachments={page.attachments}
                  saving={updatePage.isPending}
                  conflict={conflict}
                  onSave={handleSaveEditor}
                  onCancel={() => {
                    if (dirty && !window.confirm(t.unsavedConfirm)) return;
                    setDirty(false);
                    setConflict(null);
                    setEditing(false);
                  }}
                  onLoadFresh={() => {
                    setConflict(null);
                    setDirty(false);
                    void refetchPage();
                  }}
                  onUploadFile={(file) => pageFiles.upload.mutateAsync({ file })}
                  onDirtyChange={setDirty}
                />
              ) : (
                <KbPageReaderBody
                  page={page}
                  canEdit={canEdit}
                  onCreateChild={(kind, parentId) => setCreateDialog({ kind, parentId })}
                  onNavigatePage={guardSelectPage}
                />
              )}

              <KbRightPanel
                open={rightOpen && !editing && page.kind === 'page'}
                tab={rightTab}
                page={page}
                onTabChange={setRightTab}
                onClose={() => setRightOpen(false)}
              />
            </div>
          </>
        ) : (
          <KbSpaceOverview
            space={space}
            treeItems={treeItems}
            canEdit={canEdit}
            onCreateNode={(kind, parentId) => setCreateDialog({ kind, parentId })}
            onSelectPage={guardSelectPage}
          />
        )}
      </div>

      <KbCreateNodeDialog
        kind={createDialog?.kind ?? null}
        title={newNodeTitle}
        pending={createPage.isPending}
        onTitleChange={setNewNodeTitle}
        onClose={() => setCreateDialog(null)}
        onSubmit={(e) => void handleCreateSubmit(e)}
      />

      {settingsOpen ? (
        <KbSpaceDialog open={settingsOpen} space={space ?? null} onOpenChange={setSettingsOpen} />
      ) : null}
    </div>
  );
}
