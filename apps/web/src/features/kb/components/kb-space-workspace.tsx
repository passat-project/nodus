import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { ui, type KbTreeItem } from '@nodus/contracts';
import { toast } from 'sonner';

import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import {
  useCreateKbPage,
  useKbPage,
  useKbPageFiles,
  useKbPageLifecycle,
  useKbSpace,
  useKbTree,
  useMoveKbPage,
  useToggleArchiveKbSpace,
  useUpdateKbPage,
} from '../api/kb-queries.js';
import { KbArticleHeader } from './kb-article-header.js';
import { KbArticleBody } from './kb-article-body.js';
import { parseKbVersionConflict } from './kb-editor-helpers.js';
import { KbErrorState, isKbNotFoundOrForbidden } from './kb-error-state.js';
import { KbRightPanel } from './kb-right-panel.js';
import { KbSpaceDialog } from './kb-space-dialog.js';
import { KbNodeTitleDialog, KbReadOnlyBanner } from './kb-space-overview.js';
import { KbTreePane } from './kb-tree-pane.js';
import {
  KbUnsavedNavigationGuard,
  useKbAutoSelectPage,
  useKbEditorSession,
  useKbLifecycleActions,
  useKbNodeDialog,
} from './kb-workspace-guards.js';

const t = ui.kb;

/** Параметры универсальной рабочей зоны базы знаний (`KbSpaceWorkspace`). */
export interface KbSpaceWorkspaceProps {
  spaceId: string;
  selectedPageId: string | null;
  onSelectPage: (pageId: string | null) => void;
  embedded?: boolean;
  /** Фабрика переключателя баз знаний для начала хлебных крошек шапки с доступом к настройкам. */
  renderSpaceSwitcher?: (ctx: {
    canManage: boolean;
    onOpenSettings: () => void;
  }) => React.ReactNode;
  /** Уведомляет контейнер о наличии несохранённых правок в редакторе (для подтверждения смены базы). */
  onDirtyChange?: (dirty: boolean) => void;
  /** Ссылка на синхронный сброс редактора: предотвращает двойной `confirm` в `KbPage` (#1709). */
  resetEditorRef?: MutableRefObject<(() => void) | null>;
}

/**
 * Универсальная рабочая зона одной базы знаний (#1208):
 * работает и на вкладке `/company/kb` раздела «Компания», и в `embedded`-режиме вкладки «База знаний» проекта.
 * Левая колонка выполнена в грамматике Мессенджера (`bg-card`, шапка `h-14` с поиском и `+`),
 * справа — шапка `h-14` с переключателем базы в начале хлебных крошек, ридер/редактор и правая панель.
 */
export function KbSpaceWorkspace({
  spaceId,
  selectedPageId,
  onSelectPage,
  embedded = false,
  renderSpaceSwitcher,
  onDirtyChange,
  resetEditorRef,
}: KbSpaceWorkspaceProps) {
  const isMobile = useIsMobile();
  const [mobileTreeOpen, setMobileTreeOpen] = useState(false);
  const [includeArchived, setIncludeArchived] = useState(false);
  /** Правая панель оглавления и версий скрыта по умолчанию, чтобы не перегружать экран чтения. */
  const [rightOpen, setRightOpen] = useState(false);
  const [rightTab, setRightTab] = useState<'toc' | 'revisions'>('toc');
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** ID только что созданной статьи, которую нужно открыть сразу в редакторе после смены `selectedPageId`. */
  const pendingEditPageIdRef = useRef<string | null>(null);
  /** Ref скролл-контейнера статьи для точной прокрутки из оглавления TOC (#1917). */
  const articleRef = useRef<HTMLElement | null>(null);

  const spaceQuery = useKbSpace(spaceId);
  const { data: space } = spaceQuery;
  const treeQuery = useKbTree(spaceId, includeArchived);
  const { data: tree, isPlaceholderData: treePlaceholder } = treeQuery;
  const pageQuery = useKbPage(selectedPageId);
  const { data: page, isLoading: pageLoading, refetch: refetchPage } = pageQuery;

  const editor = useKbEditorSession({
    page,
    pageIsPlaceholder: pageQuery.isPlaceholderData,
    refetchPage,
    onDirtyChange,
  });
  const { editing, dirty, setDirty, dirtyRef, resetEditor, startEdit } = editor;

  if (resetEditorRef) resetEditorRef.current = resetEditor;

  const createPage = useCreateKbPage(spaceId);
  const updatePage = useUpdateKbPage(spaceId, { silentConflict: true });
  const movePage = useMoveKbPage(spaceId);
  const lifecycle = useKbPageLifecycle(spaceId);
  const toggleArchiveSpace = useToggleArchiveKbSpace(spaceId);
  const pageFiles = useKbPageFiles(selectedPageId ?? '');

  useKbAutoSelectPage({ selectedPageId, page, tree, treePlaceholder, onSelectPage });

  // Сбрасываем редактор/фильтры только при реальной смене `spaceId`/`selectedPageId`,
  // а не при повторном setup `useEffect` после возврата из `<Activity mode="hidden">` (#1992).
  const prevScopeRef = useRef({ spaceId, pageId: selectedPageId });
  useEffect(() => {
    const prev = prevScopeRef.current;
    if (prev.spaceId === spaceId && prev.pageId === selectedPageId) return;
    if (prev.spaceId !== spaceId) {
      setIncludeArchived(false);
      setSettingsOpen(false);
    }
    prevScopeRef.current = { spaceId, pageId: selectedPageId };
    if (selectedPageId && pendingEditPageIdRef.current === selectedPageId) {
      pendingEditPageIdRef.current = null;
    } else resetEditor();
  }, [resetEditor, selectedPageId, spaceId]);

  const guardSelectPage = useCallback(
    (nextId: string | null) => {
      if (editing && dirty && !window.confirm(t.unsavedConfirm)) return;
      resetEditor();
      onSelectPage(nextId);
    },
    [dirty, editing, onSelectPage, resetEditor],
  );

  const {
    nodeDialog,
    setNodeDialog,
    nodeDialogTitle,
    setNodeDialogTitle,
    openCreate,
    openRename,
    handleNodeDialogSubmit,
  } = useKbNodeDialog({
    editing,
    dirty,
    pendingEditPageIdRef,
    createPage: (input) => createPage.mutateAsync(input),
    renamePage: (pageId, title) => updatePage.mutateAsync({ pageId, input: { title } }),
    startEdit,
    onSelectPage,
  });

  const handleSaveEditor = async (payload: {
    title: string;
    contentMarkdown: string;
    changeNote: string | null;
    forceOverwrite?: boolean;
  }) => {
    if (!page) return;
    try {
      const versionGuard = payload.forceOverwrite
        ? {}
        : { expectedVersion: editor.editingBaseVersion ?? page.version };
      await updatePage.mutateAsync({
        pageId: page.id,
        input: {
          title: payload.title,
          contentMarkdown: payload.contentMarkdown,
          changeNote: payload.changeNote,
          ...versionGuard,
        },
      });
      resetEditor();
      toast.success(t.saved);
    } catch (error) {
      const info = parseKbVersionConflict(error, page.version);
      if (info) editor.setConflict(info);
    }
  };

  const { handleArchiveItem, handleDeleteItem } = useKbLifecycleActions({
    selectedPageId,
    resetEditor,
    onSelectPage,
    archivePage: (id) => lifecycle.archive.mutateAsync(id),
    deletePage: (id) => lifecycle.remove.mutateAsync(id),
  });

  const canRestoreSpace = !isMobile && Boolean(space?.access.canManage && space?.archivedAt);
  const canEdit = Boolean(space?.access.canEdit);
  const treeItems = tree?.items ?? [];
  const activePage = page?.kind === 'folder' ? null : (page ?? null);
  const isStalePlaceholder =
    Boolean(activePage && selectedPageId && activePage.id !== selectedPageId) || treePlaceholder;
  const openSettings = () => setSettingsOpen(true);
  const togglePin = (item: Pick<KbTreeItem, 'id' | 'isPinned'>) =>
    updatePage.mutate({ pageId: item.id, input: { isPinned: !item.isPinned } });

  if (spaceQuery.isError && (!space || isKbNotFoundOrForbidden(spaceQuery.error))) {
    return (
      <KbErrorState
        error={spaceQuery.error}
        notFoundTitle={t.spaceNotFoundTitle}
        notFoundHint={t.spaceNotFoundHint}
        onRetry={() => void spaceQuery.refetch()}
      />
    );
  }

  /** Конфиг пропсов левой панели дерева (компактная сборка по I5). */
  const treePaneProps = {
    embedded,
    loading: treeQuery.isLoading,
    treeError:
      treeQuery.isError && (!tree || isKbNotFoundOrForbidden(treeQuery.error))
        ? treeQuery.error
        : undefined,
    onRetryTree: () => void treeQuery.refetch(),
    spaceId,
    items: treeItems,
    selectedPageId,
    canEdit,
    includeArchived,
    onToggleArchived: setIncludeArchived,
    onSelectPage: guardSelectPage,
    onCreateNode: openCreate,
    onRename: openRename,
    onTogglePin: togglePin,
    onArchive: (item: KbTreeItem) => void handleArchiveItem(item),
    onRestore: (item: KbTreeItem) => lifecycle.restore.mutate(item.id),
    onDelete: (item: KbTreeItem) => void handleDeleteItem(item),
    onMove: (pageId: string, parentId: string | null, position: number) =>
      movePage.mutate({ pageId, input: { parentId, position } }),
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card">
      <KbUnsavedNavigationGuard
        dirty={editing && dirty}
        dirtyRef={dirtyRef}
        enableRouterBlocker={!embedded}
      />
      <KbReadOnlyBanner
        reason={space?.access.readOnlyReason}
        canRestoreSpace={canRestoreSpace}
        restoringSpace={toggleArchiveSpace.isPending}
        onRestoreSpace={() => toggleArchiveSpace.mutate(false)}
      />

      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {!isMobile ? <KbTreePane {...treePaneProps} /> : null}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
          <KbArticleHeader
            page={activePage}
            spaceName={space?.name}
            editing={isMobile ? false : editing}
            rightOpen={rightOpen}
            actionsDisabled={isStalePlaceholder}
            mobileMode={isMobile}
            onOpenMobileTree={() => setMobileTreeOpen(true)}
            spaceSwitcher={renderSpaceSwitcher?.({
              canManage: !isMobile && Boolean(space?.access.canManage),
              onOpenSettings: openSettings,
            })}
            onSelectBreadcrumb={guardSelectPage}
            onStartEdit={() => startEdit(activePage?.id ?? null, activePage?.version ?? null)}
            onPublishToggle={() =>
              activePage &&
              updatePage.mutate({
                pageId: activePage.id,
                input: { status: activePage.status === 'published' ? 'draft' : 'published' },
              })
            }
            onTogglePin={() => activePage && togglePin(activePage)}
            onToggleRightPanel={() => setRightOpen((prev) => !prev)}
            onArchive={() => activePage && void handleArchiveItem(activePage)}
            onRestore={() => activePage && lifecycle.restore.mutate(activePage.id)}
            onDelete={() => activePage && void handleDeleteItem(activePage)}
            onOpenSpaceSettings={openSettings}
          />

          <KbArticleBody
            spaceId={spaceId}
            space={space}
            treeItems={treeItems}
            selectedPageId={selectedPageId}
            activePage={activePage}
            pageKind={page?.kind}
            pageLoading={pageLoading}
            pageError={
              pageQuery.isError && (!activePage || isKbNotFoundOrForbidden(pageQuery.error))
                ? pageQuery.error
                : undefined
            }
            onRetryPage={() => void refetchPage()}
            isMobile={isMobile}
            mobileTreeOpen={mobileTreeOpen}
            onMobileTreeOpenChange={setMobileTreeOpen}
            canEdit={canEdit}
            editing={editing}
            editorSessionSeq={editor.editorSessionSeq}
            dirty={dirty}
            embedded={embedded}
            saving={updatePage.isPending}
            conflict={editor.conflict}
            onSelectPage={guardSelectPage}
            onCreateNode={openCreate}
            onSaveEditor={handleSaveEditor}
            onResetEditor={resetEditor}
            onLoadFresh={editor.loadFresh}
            onUploadFile={(file) => pageFiles.upload.mutateAsync({ file })}
            onDirtyChange={setDirty}
            articleRef={articleRef}
          />
        </div>

        <KbRightPanel
          open={Boolean(activePage) && rightOpen && !editing}
          tab={rightTab}
          page={activePage}
          articleRef={articleRef}
          onTabChange={setRightTab}
          onClose={() => setRightOpen(false)}
        />
      </div>

      <KbNodeTitleDialog
        dialog={nodeDialog}
        title={nodeDialogTitle}
        pending={createPage.isPending || updatePage.isPending}
        onTitleChange={setNodeDialogTitle}
        onClose={() => setNodeDialog(null)}
        onSubmit={(e) => void handleNodeDialogSubmit(e)}
      />

      {settingsOpen && <KbSpaceDialog open space={space ?? null} onOpenChange={setSettingsOpen} />}
    </div>
  );
}
