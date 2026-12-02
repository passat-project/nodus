import { useCallback, useEffect, useRef, useState } from 'react';
import { ui, type KbTreeItem } from '@nodus/contracts';
import { toast } from 'sonner';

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
import { parseKbVersionConflict } from './kb-editor-helpers.js';
import { KbEditor, type KbVersionConflictInfo } from './kb-editor.js';
import { KbRightPanel } from './kb-right-panel.js';
import { KbSpaceDialog } from './kb-space-dialog.js';
import {
  KbArticleSkeleton,
  KbCreateNodeDialog,
  KbPageReaderBody,
  KbReadOnlyBanner,
  KbSpaceOverview,
  KbSpaceSidebarHeader,
  KbTreeSkeleton,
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
  /** Уведомляет контейнер о наличии несохранённых правок в редакторе (для подтверждения смены базы). */
  onDirtyChange?: (dirty: boolean) => void;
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
  onDirtyChange,
}: KbSpaceWorkspaceProps) {
  const [includeArchived, setIncludeArchived] = useState(false);
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [conflict, setConflict] = useState<KbVersionConflictInfo | null>(null);
  /** Правая панель оглавления и версий скрыта по умолчанию, чтобы не перегружать экран чтения. */
  const [rightOpen, setRightOpen] = useState(false);
  const [rightTab, setRightTab] = useState<'toc' | 'revisions'>('toc');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [createDialog, setCreateDialog] = useState<{
    kind: 'folder' | 'page';
    parentId: string | null;
  } | null>(null);
  const [newNodeTitle, setNewNodeTitle] = useState('');
  /** ID только что созданной статьи, которую нужно открыть сразу в редакторе после смены `selectedPageId`. */
  const pendingEditPageIdRef = useRef<string | null>(null);

  const resetEditor = useCallback(() => {
    setEditing(false);
    setDirty(false);
    setConflict(null);
  }, []);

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

  // При внешней смене страницы (Ctrl+K, переключение базы) сбрасываем режим редактирования и грязный флаг.
  useEffect(() => {
    if (selectedPageId && pendingEditPageIdRef.current === selectedPageId) {
      pendingEditPageIdRef.current = null;
      return;
    }
    resetEditor();
  }, [resetEditor, selectedPageId, spaceId]);

  useEffect(() => {
    onDirtyChange?.(editing && dirty);
  }, [dirty, editing, onDirtyChange]);

  const guardSelectPage = useCallback(
    (nextId: string | null) => {
      if (editing && dirty && !window.confirm(t.unsavedConfirm)) return;
      resetEditor();
      onSelectPage(nextId);
    },
    [dirty, editing, onSelectPage, resetEditor],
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
    if (created.kind === 'page') {
      pendingEditPageIdRef.current = created.id;
      setEditing(true);
    }
    onSelectPage(created.id);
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
      resetEditor();
      toast.success(t.saved);
    } catch (error) {
      const info = parseKbVersionConflict(error, page.version);
      if (info) setConflict(info);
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
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card">
      <KbReadOnlyBanner reason={space?.access.readOnlyReason} />

      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <div
          className={`flex h-full shrink-0 flex-col border-r border-border ${embedded ? 'w-60' : 'w-68'}`}
        >
          <KbSpaceSidebarHeader
            space={space}
            spaceSwitcher={spaceSwitcher}
            headerExtra={headerExtra}
            onOpenSettings={() => setSettingsOpen(true)}
          />

          <div className="min-h-0 flex-1">
            {treeLoading ? (
              <KbTreeSkeleton />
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
          {selectedPageId && pageLoading ? (
            <KbArticleSkeleton />
          ) : page ? (
            <>
              <KbArticleHeader
                page={page}
                editing={editing}
                rightOpen={rightOpen}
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
                onToggleRightPanel={() => setRightOpen((prev) => !prev)}
                onArchive={() => void handleArchiveItem(page)}
                onRestore={() => lifecycle.restore.mutate(page.id)}
                onDelete={() => void handleDeleteItem(page)}
                onOpenSpaceSettings={() => setSettingsOpen(true)}
              />

              <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
                {editing && page.access.canEdit && page.status !== 'archived' ? (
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
                      resetEditor();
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

        <KbRightPanel
          open={Boolean(page) && rightOpen && !editing && page?.kind === 'page'}
          tab={rightTab}
          page={page ?? null}
          onTabChange={setRightTab}
          onClose={() => setRightOpen(false)}
        />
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
