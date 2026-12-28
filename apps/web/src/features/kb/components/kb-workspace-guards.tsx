import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import { useBlocker } from '@tanstack/react-router';
import {
  ui,
  type CreateKbPageInput,
  type KbPageDetail,
  type KbTreeItem,
  type KbTreeResponse,
} from '@nodus/contracts';

import { toastApiError } from '../../../shared/api/error-toast.js';
import { isDesktopShell } from '../../../shared/desktop/desktop-bridge.js';
import { useTabId } from '../../../shared/lib/tab-context.js';
import { setTabDirty } from '../../../shared/lib/tab-dirty-registry.js';
import { isTabHiddenInActivity } from '../../../shared/lib/tab-scoped-store.js';
import { pickDefaultKbPageId, pickFirstKbPageInFolder } from '../lib/kb-tree-utils.js';
import type { KbVersionConflictInfo } from './kb-editor.js';
import type { KbNodeDialogState } from './kb-space-overview.js';

const t = ui.kb;

/** Подтверждает и выполняет архивацию или удаление узла с корректным сбросом редактора. */
export function useKbLifecycleActions({
  selectedPageId,
  resetEditor,
  onSelectPage,
  archivePage,
  deletePage,
}: {
  selectedPageId: string | null;
  resetEditor: () => void;
  onSelectPage: (pageId: string | null) => void;
  archivePage: (pageId: string) => Promise<unknown>;
  deletePage: (pageId: string) => Promise<unknown>;
}) {
  const handleArchiveItem = async (item: Pick<KbTreeItem, 'id' | 'kind'>) => {
    const body = item.kind === 'folder' ? t.archiveFolderConfirmBody : t.archivePageConfirmBody;
    if (!window.confirm(`${t.archiveConfirmTitle}\n\n${body}`)) return;
    await archivePage(item.id);
    if (selectedPageId === item.id) resetEditor();
  };
  const handleDeleteItem = async (item: Pick<KbTreeItem, 'id'>) => {
    if (!window.confirm(`${t.deleteConfirmTitle}\n\n${t.deleteConfirmBody}`)) return;
    await deletePage(item.id);
    if (selectedPageId === item.id) {
      resetEditor();
      onSelectPage(null);
    }
  };
  return { handleArchiveItem, handleDeleteItem };
}

/** Управляет диалогом создания/переименования узла дерева БЗ с защитой несохранённого черновика. */
export function useKbNodeDialog({
  editing,
  dirty,
  pendingEditPageIdRef,
  createPage,
  renamePage,
  startEdit,
  onSelectPage,
}: {
  editing: boolean;
  dirty: boolean;
  pendingEditPageIdRef: MutableRefObject<string | null>;
  createPage: (input: CreateKbPageInput) => Promise<KbPageDetail>;
  renamePage: (pageId: string, title: string) => Promise<unknown>;
  startEdit: (pageId: string, version: number) => void;
  onSelectPage: (pageId: string) => void;
}) {
  const [nodeDialog, setNodeDialog] = useState<KbNodeDialogState | null>(null);
  const [nodeDialogTitle, setNodeDialogTitle] = useState('');

  const openCreate = (kind: 'folder' | 'page', parentId: string | null) => {
    setNodeDialog({ mode: 'create', kind, parentId });
    setNodeDialogTitle('');
  };
  const openRename = (item: KbTreeItem) => {
    setNodeDialog({ mode: 'rename', id: item.id });
    setNodeDialogTitle(item.title);
  };
  const handleNodeDialogSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = nodeDialogTitle.trim();
    if (!nodeDialog || !trimmed) return;
    if (nodeDialog.mode === 'rename') {
      await renamePage(nodeDialog.id, trimmed);
      setNodeDialog(null);
      setNodeDialogTitle('');
      return;
    }
    if (nodeDialog.kind === 'page' && editing && dirty && !window.confirm(t.unsavedConfirm)) {
      return;
    }
    const created = await createPage({
      kind: nodeDialog.kind,
      parentId: nodeDialog.parentId,
      title: trimmed,
      contentMarkdown: '',
      status: 'published',
      isPinned: false,
    });
    setNodeDialog(null);
    setNodeDialogTitle('');
    if (created.kind === 'page') {
      pendingEditPageIdRef.current = created.id;
      startEdit(created.id, created.version);
      onSelectPage(created.id);
    }
  };
  return {
    nodeDialog,
    setNodeDialog,
    nodeDialogTitle,
    setNodeDialogTitle,
    openCreate,
    openRename,
    handleNodeDialogSubmit,
  };
}

/** Автовыбирает первую статью базы или папки, если не выбрана статья или открыт узел-папка. */
export function useKbAutoSelectPage({
  selectedPageId,
  page,
  tree,
  treePlaceholder,
  onSelectPage,
}: {
  selectedPageId: string | null;
  page: KbPageDetail | undefined;
  tree: KbTreeResponse | undefined;
  treePlaceholder: boolean;
  onSelectPage: (pageId: string | null) => void;
}) {
  useEffect(() => {
    if (!selectedPageId && tree && !treePlaceholder && tree.items.length > 0) {
      const def = pickDefaultKbPageId(tree.items);
      if (def) onSelectPage(def);
    }
    if (page?.kind === 'folder' && tree && !treePlaceholder) {
      const nextId =
        pickFirstKbPageInFolder(tree.items, page.id) ?? pickDefaultKbPageId(tree.items);
      onSelectPage(nextId && nextId !== page.id ? nextId : null);
    }
  }, [onSelectPage, page?.id, page?.kind, selectedPageId, tree, treePlaceholder]);
}

/**
 * Управляет состоянием редактора статьи Базы знаний (#1709):
 * - фиксирует `editingPageId`, `editingBaseVersion` и `editorSessionSeq`, чтобы фоновый
 *   WS-рефетч или `placeholderData` старой статьи не сбрасывали текст и не вызывали ложный конфликт;
 * - безопасно обрабатывает сбой сети и гонку смены статьи в `loadFresh`.
 */
export function useKbEditorSession({
  page,
  pageIsPlaceholder,
  refetchPage,
  onDirtyChange,
}: {
  page: KbPageDetail | undefined;
  pageIsPlaceholder: boolean;
  refetchPage: () => Promise<{ data?: KbPageDetail; isError?: boolean; error?: unknown }>;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [editorSessionSeq, setEditorSessionSeq] = useState(0);
  const [editingPageId, setEditingPageId] = useState<string | null>(null);
  const [editingBaseVersion, setEditingBaseVersion] = useState<number | null>(null);
  const [conflict, setConflict] = useState<KbVersionConflictInfo | null>(null);
  const dirtyRef = useRef(false);
  const sessionSeqRef = useRef(0);
  const editingPageIdRef = useRef<string | null>(null);
  dirtyRef.current = editing && dirty;
  editingPageIdRef.current = editing ? editingPageId : null;

  const resetEditor = useCallback(() => {
    dirtyRef.current = false;
    editingPageIdRef.current = null;
    sessionSeqRef.current += 1;
    setEditing(false);
    setDirty(false);
    setConflict(null);
    setEditingPageId(null);
    setEditingBaseVersion(null);
  }, []);

  const startEdit = useCallback((pageId: string | null, baseVersion: number | null) => {
    dirtyRef.current = false;
    editingPageIdRef.current = pageId;
    sessionSeqRef.current += 1;
    setConflict(null);
    setDirty(false);
    setEditingPageId(pageId);
    setEditingBaseVersion(baseVersion);
    setEditorSessionSeq(sessionSeqRef.current);
    setEditing(true);
  }, []);

  const loadFresh = useCallback(() => {
    const targetSession = sessionSeqRef.current;
    const targetPageId = editingPageIdRef.current;
    void (async () => {
      const res = await refetchPage();
      if (sessionSeqRef.current !== targetSession || editingPageIdRef.current !== targetPageId) {
        return;
      }
      if (res.isError || !res.data) {
        toastApiError(res.error ?? new Error('Failed to reload page'));
        return;
      }
      dirtyRef.current = false;
      sessionSeqRef.current += 1;
      setEditingBaseVersion(res.data.version);
      setConflict(null);
      setDirty(false);
      setEditorSessionSeq(sessionSeqRef.current);
    })();
  }, [refetchPage]);

  useEffect(() => {
    onDirtyChange?.(editing && dirty);
  }, [dirty, editing, onDirtyChange]);

  useEffect(() => {
    if (
      !editing ||
      !page ||
      pageIsPlaceholder ||
      !editingPageId ||
      page.id !== editingPageId ||
      editingBaseVersion === null
    ) {
      return;
    }
    if (page.version > editingBaseVersion) {
      setConflict({
        currentVersion: page.version,
        updatedBy: page.updatedBy?.displayName ?? null,
      });
    }
  }, [editing, editingBaseVersion, editingPageId, page, pageIsPlaceholder]);

  return {
    editing,
    dirty,
    setDirty,
    dirtyRef,
    editorSessionSeq,
    editingBaseVersion,
    conflict,
    setConflict,
    resetEditor,
    startEdit,
    loadFresh,
  };
}

/**
 * Защита несохранённого черновика статьи БЗ при закрытии вкладки (`beforeunload`)
 * и SPA-переходах (`useBlocker`) (#1709).
 */
export function KbUnsavedNavigationGuard({
  dirty,
  dirtyRef,
  enableRouterBlocker,
}: {
  dirty: boolean;
  dirtyRef: MutableRefObject<boolean>;
  enableRouterBlocker: boolean;
}) {
  const tabId = useTabId();

  // Синхронизация признака несохранённой статьи БЗ в реестр вкладки (#1992):
  // сохраняем dirty при скрытии `<Activity mode="hidden">`, но сбрасываем при реальном
  // unmount внутри активной вкладки (переход на другой раздел / закрытие embedded-БЗ).
  useEffect(() => {
    setTabDirty(tabId, 'kb-editor', dirty);
    return () => {
      if (!isTabHiddenInActivity(tabId)) {
        setTabDirty(tabId, 'kb-editor', false);
      }
    };
  }, [tabId, dirty]);

  useEffect(() => {
    // В десктопе работает единый `beforeunload` в `DesktopWorkspaceShell` (Р9 #1992).
    if (!dirty || isDesktopShell()) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!dirtyRef.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [dirty, dirtyRef]);

  if (!enableRouterBlocker) return null;
  return <KbRouterBlocker dirty={dirty} dirtyRef={dirtyRef} />;
}

/** Внутренний SPA-блокер: активен только при `dirty`, стабильный `shouldBlockFn` без переподписок. */
function KbRouterBlocker({
  dirty,
  dirtyRef,
}: {
  dirty: boolean;
  dirtyRef: MutableRefObject<boolean>;
}) {
  const tabId = useTabId();
  const shouldBlockFn = useCallback(
    ({ current, next }: { current: { pathname: string }; next: { pathname: string } }) => {
      if (!dirtyRef.current) return false;
      if (current.pathname === next.pathname) return false;
      const confirmed = window.confirm(t.unsavedConfirm);
      if (confirmed) {
        dirtyRef.current = false;
        setTabDirty(tabId, 'kb-editor', false);
      }
      return !confirmed;
    },
    [dirtyRef, tabId],
  );
  useBlocker({
    shouldBlockFn,
    disabled: !dirty,
    enableBeforeUnload: false,
  });
  return null;
}
