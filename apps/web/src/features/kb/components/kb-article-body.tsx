import type { RefObject } from 'react';
import { ui, type KbPageDetail, type KbSpaceDetail, type KbTreeItem } from '@nodus/contracts';

import { KbEditor, type KbVersionConflictInfo } from './kb-editor.js';
import { isKbNotFoundOrForbidden, KbErrorState } from './kb-error-state.js';
import { KbMobileTree, KbMobileTreeSheet } from './kb-mobile-tree-sheet.js';
import { KbArticleSkeleton, KbPageReaderBody, KbSpaceOverview } from './kb-space-overview.js';

const t = ui.kb;

/**
 * Центральное тело статьи Базы знаний: скелетон, мобильное дерево разделов,
 * обзор пространства, Tiptap-редактор (только десктоп) или Markdown-ридер.
 * Вынесено из `kb-space-workspace.tsx` по правилу I5 (≤ 300 строк).
 */
export function KbArticleBody({
  spaceId,
  space,
  treeItems,
  selectedPageId,
  activePage,
  pageKind,
  pageLoading,
  pageError,
  onRetryPage,
  isMobile,
  mobileTreeOpen,
  onMobileTreeOpenChange,
  canEdit,
  editing,
  editorSessionSeq,
  dirty,
  embedded,
  saving,
  conflict,
  onSelectPage,
  onCreateNode,
  onSaveEditor,
  onResetEditor,
  onLoadFresh,
  onUploadFile,
  onDirtyChange,
  articleRef,
}: {
  spaceId: string;
  space: KbSpaceDetail | undefined;
  treeItems: readonly KbTreeItem[];
  selectedPageId: string | null;
  activePage: KbPageDetail | null;
  pageKind: 'folder' | 'page' | undefined;
  pageLoading: boolean;
  pageError?: unknown;
  onRetryPage?: () => void;
  isMobile: boolean;
  mobileTreeOpen: boolean;
  onMobileTreeOpenChange: (open: boolean) => void;
  canEdit: boolean;
  editing: boolean;
  editorSessionSeq: number;
  dirty: boolean;
  embedded: boolean;
  saving: boolean;
  conflict: KbVersionConflictInfo | null;
  onSelectPage: (pageId: string) => void;
  onCreateNode: (kind: 'folder' | 'page', parentId: string | null) => void;
  onSaveEditor: (payload: {
    title: string;
    contentMarkdown: string;
    changeNote: string | null;
    forceOverwrite?: boolean;
  }) => Promise<void>;
  onResetEditor: () => void;
  onLoadFresh: () => void;
  onUploadFile: React.ComponentProps<typeof KbEditor>['onUploadFile'];
  onDirtyChange: (dirty: boolean) => void;
  articleRef?: RefObject<HTMLElement | null>;
}) {
  const treeSheet = isMobile ? (
    <KbMobileTreeSheet
      open={mobileTreeOpen}
      onOpenChange={onMobileTreeOpenChange}
      spaceId={spaceId}
      items={treeItems}
      selectedPageId={selectedPageId}
      onSelectPage={onSelectPage}
    />
  ) : null;

  if (selectedPageId && pageError && (!activePage || isKbNotFoundOrForbidden(pageError))) {
    return (
      <>
        <KbErrorState error={pageError} onRetry={onRetryPage} />
        {treeSheet}
      </>
    );
  }

  if (!activePage) {
    if (selectedPageId && (pageLoading || pageKind === 'folder')) {
      return (
        <>
          <KbArticleSkeleton />
          {treeSheet}
        </>
      );
    }
    if (isMobile && treeItems.length > 0) {
      return (
        <>
          <KbMobileTree
            spaceId={spaceId}
            items={treeItems}
            selectedPageId={selectedPageId}
            onSelectPage={onSelectPage}
          />
          {treeSheet}
        </>
      );
    }
    return (
      <>
        <KbSpaceOverview
          space={space}
          treeItems={treeItems}
          canEdit={!isMobile && canEdit}
          onCreateNode={onCreateNode}
          onSelectPage={onSelectPage}
        />
        {treeSheet}
      </>
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      {!isMobile &&
      editing &&
      activePage.id === selectedPageId &&
      activePage.access.canEdit &&
      activePage.status !== 'archived' ? (
        <KbEditor
          key={`${activePage.id}-${editorSessionSeq}`}
          initialTitle={activePage.title}
          initialMarkdown={activePage.contentMarkdown}
          attachments={activePage.attachments}
          saving={saving}
          conflict={conflict}
          onSave={onSaveEditor}
          onCancel={() => (!dirty || window.confirm(t.unsavedConfirm)) && onResetEditor()}
          onLoadFresh={onLoadFresh}
          onUploadFile={onUploadFile}
          onDirtyChange={onDirtyChange}
        />
      ) : (
        <KbPageReaderBody
          page={activePage}
          onNavigatePage={onSelectPage}
          followUrlHash={!embedded}
          articleRef={articleRef}
        />
      )}
      {treeSheet}
    </div>
  );
}
