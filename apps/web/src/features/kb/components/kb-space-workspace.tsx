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
import { pickDefaultKbPageId, pickFirstKbPageInFolder } from '../lib/kb-tree-utils.js';
import { KbArticleHeader } from './kb-article-header.js';
import { parseKbVersionConflict } from './kb-editor-helpers.js';
import { KbEditor, type KbVersionConflictInfo } from './kb-editor.js';
import { KbRightPanel } from './kb-right-panel.js';
import { KbSpaceDialog } from './kb-space-dialog.js';
import {
  KbArticleSkeleton,
  KbNodeTitleDialog,
  KbPageReaderBody,
  KbReadOnlyBanner,
  KbSpaceOverview,
  type KbNodeDialogState,
} from './kb-space-overview.js';
import { KbTreePane } from './kb-tree-pane.js';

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
}

/**
 * Универсальная рабочая зона одной базы знаний (#1208):
 * работает и на основном экране `/kb`, и в `embedded`-режиме вкладки «База знаний» проекта.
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
}: KbSpaceWorkspaceProps) {
  const [includeArchived, setIncludeArchived] = useState(false);
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [conflict, setConflict] = useState<KbVersionConflictInfo | null>(null);
  /** Правая панель оглавления и версий скрыта по умолчанию, чтобы не перегружать экран чтения. */
  const [rightOpen, setRightOpen] = useState(false);
  const [rightTab, setRightTab] = useState<'toc' | 'revisions'>('toc');
  const [settingsOpen, setSettingsOpen] = useState(false);
  /** Состояние универсального диалога создания/переименования узла дерева БЗ. */
  const [nodeDialog, setNodeDialog] = useState<KbNodeDialogState | null>(null);
  const [nodeDialogTitle, setNodeDialogTitle] = useState('');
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

  // При прямом переходе по старой ссылке на папку открываем её первую неархивную статью (или обзор).
  useEffect(() => {
    if (page?.kind !== 'folder' || !tree) return;
    const nextId = pickFirstKbPageInFolder(tree.items, page.id) ?? pickDefaultKbPageId(tree.items);
    onSelectPage(nextId && nextId !== page.id ? nextId : null);
  }, [onSelectPage, page?.id, page?.kind, tree]);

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

  /** Создаёт новый узел дерева БЗ либо переименовывает существующий по ПКМ-меню. */
  const handleNodeDialogSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = nodeDialogTitle.trim();
    if (!nodeDialog || !trimmed) return;
    if (nodeDialog.mode === 'rename') {
      await updatePage.mutateAsync({ pageId: nodeDialog.id, input: { title: trimmed } });
      setNodeDialog(null);
      setNodeDialogTitle('');
      return;
    }
    const created = await createPage.mutateAsync({
      kind: nodeDialog.kind,
      parentId: nodeDialog.parentId,
      title: trimmed,
      contentMarkdown: '',
      status: 'published',
      isPinned: false,
    });
    setNodeDialog(null);
    setNodeDialogTitle('');
    // Новая папка остаётся контейнером слева без сброса открытой статьи; статью сразу открываем в редакторе.
    if (created.kind === 'page') {
      pendingEditPageIdRef.current = created.id;
      setEditing(true);
      onSelectPage(created.id);
    }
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
  const canManage = Boolean(space?.access.canManage);
  const treeItems = tree?.items ?? [];
  /** Открытая статья (папки не отображаются справа и автоматически переводятся на первую дочернюю статью). */
  const activePage = page?.kind === 'folder' ? null : (page ?? null);
  /** Защита от действий по устаревшему `placeholderData`, пока новая выбранная статья ещё грузится (#1215). */
  const pageMatchesSelection = Boolean(
    activePage && (!selectedPageId || activePage.id === selectedPageId),
  );
  const openSettings = () => setSettingsOpen(true);
  const openCreate = (kind: 'folder' | 'page', parentId: string | null) => {
    setNodeDialog({ mode: 'create', kind, parentId });
    setNodeDialogTitle('');
  };
  const openRename = (item: KbTreeItem) => {
    setNodeDialog({ mode: 'rename', id: item.id });
    setNodeDialogTitle(item.title);
  };
  const togglePin = (item: Pick<KbTreeItem, 'id' | 'isPinned'>) =>
    updatePage.mutate({ pageId: item.id, input: { isPinned: !item.isPinned } });
  const resolvedSpaceSwitcher = renderSpaceSwitcher?.({ canManage, onOpenSettings: openSettings });

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card">
      <KbReadOnlyBanner reason={space?.access.readOnlyReason} />

      <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        <KbTreePane
          embedded={embedded}
          loading={treeLoading}
          spaceId={spaceId}
          items={treeItems}
          selectedPageId={selectedPageId}
          canEdit={canEdit}
          includeArchived={includeArchived}
          onToggleArchived={setIncludeArchived}
          onSelectPage={guardSelectPage}
          onCreateNode={openCreate}
          onRename={openRename}
          onTogglePin={togglePin}
          onArchive={(item) => void handleArchiveItem(item)}
          onRestore={(item) => lifecycle.restore.mutate(item.id)}
          onDelete={(item) => void handleDeleteItem(item)}
          onMove={(pageId, parentId, position) =>
            movePage.mutate({ pageId, input: { parentId, position } })
          }
        />

        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-card">
          <KbArticleHeader
            page={activePage}
            spaceName={space?.name}
            editing={editing}
            rightOpen={rightOpen}
            spaceSwitcher={resolvedSpaceSwitcher}
            onSelectBreadcrumb={guardSelectPage}
            onStartEdit={() => {
              if (!pageMatchesSelection) return;
              setConflict(null);
              setEditing(true);
            }}
            onPublishToggle={() => {
              if (!activePage || !pageMatchesSelection) return;
              updatePage.mutate({
                pageId: activePage.id,
                input: { status: activePage.status === 'published' ? 'draft' : 'published' },
              });
            }}
            onTogglePin={() => activePage && pageMatchesSelection && togglePin(activePage)}
            onToggleRightPanel={() => setRightOpen((prev) => !prev)}
            onArchive={() =>
              activePage && pageMatchesSelection && void handleArchiveItem(activePage)
            }
            onRestore={() =>
              activePage && pageMatchesSelection && lifecycle.restore.mutate(activePage.id)
            }
            onDelete={() => activePage && pageMatchesSelection && void handleDeleteItem(activePage)}
            onOpenSpaceSettings={openSettings}
          />

          {!activePage ? (
            selectedPageId && (pageLoading || page?.kind === 'folder') ? (
              <KbArticleSkeleton />
            ) : (
              <KbSpaceOverview
                space={space}
                treeItems={treeItems}
                canEdit={canEdit}
                onCreateNode={openCreate}
                onSelectPage={guardSelectPage}
              />
            )
          ) : (
            <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
              {editing && activePage.access.canEdit && activePage.status !== 'archived' ? (
                <KbEditor
                  key={`${activePage.id}-v${activePage.version}`}
                  initialTitle={activePage.title}
                  initialMarkdown={activePage.contentMarkdown}
                  attachments={activePage.attachments}
                  saving={updatePage.isPending}
                  conflict={conflict}
                  onSave={handleSaveEditor}
                  onCancel={() => {
                    if (!dirty || window.confirm(t.unsavedConfirm)) resetEditor();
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
                <KbPageReaderBody page={activePage} onNavigatePage={guardSelectPage} />
              )}
            </div>
          )}
        </div>

        <KbRightPanel
          open={Boolean(activePage) && rightOpen && !editing}
          tab={rightTab}
          page={activePage}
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

      {settingsOpen ? (
        <KbSpaceDialog open={settingsOpen} space={space ?? null} onOpenChange={setSettingsOpen} />
      ) : null}
    </div>
  );
}
