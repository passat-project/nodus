import type { RefObject } from 'react';
import { AlertTriangle, FilePlus2, FolderPlus, Pin, RotateCcw } from 'lucide-react';
import { ui, type KbPageDetail, type KbSpaceDetail, type KbTreeItem } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Skeleton } from '@nodus/ui/components/skeleton';

import { formatListTimestamp } from '../../../shared/lib/format.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import { KbMarkdownView } from './kb-markdown-view.js';

const t = ui.kb;

/**
 * Экран обзора базы знаний (когда не выбрана статья), область чтения статьи
 * и универсальный диалог создания/переименования узла (#1208).
 * Вынесены из `kb-space-workspace.tsx` по правилу I5 (≤ 300 строк).
 */

/** Состояние диалога создания новой папки/статьи или переименования существующего узла БЗ. */
export type KbNodeDialogState =
  | { mode: 'create'; kind: 'folder' | 'page'; parentId: string | null }
  | { mode: 'rename'; id: string };

/** Стартовый экран пустой или обзорной базы знаний с быстрым созданием и списком недавних статей. */
export function KbSpaceOverview({
  space,
  treeItems,
  canEdit,
  onCreateNode,
  onSelectPage,
}: {
  space: KbSpaceDetail | undefined;
  treeItems: readonly KbTreeItem[];
  canEdit: boolean;
  onCreateNode: (kind: 'folder' | 'page', parentId: string | null) => void;
  onSelectPage: (pageId: string) => void;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center p-4 text-center md:p-8">
      <div className="max-w-md space-y-3">
        <h2 className="text-lg font-semibold text-foreground">{space?.name ?? t.overviewTitle}</h2>
        <p className="text-sm text-muted-foreground">
          {space?.description ? space.description : t.emptySpaceHint}
        </p>
        {canEdit ? (
          <div className="flex justify-center gap-2 pt-2">
            <Button type="button" size="sm" onClick={() => onCreateNode('page', null)}>
              <FilePlus2 className="mr-1.5 size-4" />
              {t.newPage}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onCreateNode('folder', null)}
            >
              <FolderPlus className="mr-1.5 size-4" />
              {t.newFolder}
            </Button>
          </div>
        ) : null}
        {treeItems.length > 0 ? (
          <div className="pt-4 text-left">
            <NodeLabel label={t.overviewRecent} className="mb-2" />
            <div className="space-y-1">
              {treeItems
                .filter((i) => i.kind === 'page')
                .slice(0, 5)
                .map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectPage(item.id)}
                    className="flex w-full items-center justify-between rounded-lg border border-border px-3 py-2 text-left text-sm hover:bg-accent/50"
                  >
                    <span className="flex min-w-0 items-start gap-2">
                      {item.isPinned ? (
                        <span className="flex h-5 shrink-0 items-center">
                          <Pin className="size-3.5 text-primary" />
                        </span>
                      ) : null}
                      <span className="pt-px line-clamp-2 font-medium leading-5">{item.title}</span>
                    </span>
                    <span className="ml-3 shrink-0 text-xs text-muted-foreground tabular-nums">
                      {formatListTimestamp(item.updatedAt)}
                    </span>
                  </button>
                ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Диалог создания новой папки/статьи или переименования существующего узла дерева БЗ. */
export function KbNodeTitleDialog({
  dialog,
  title,
  pending,
  onTitleChange,
  onClose,
  onSubmit,
}: {
  dialog: KbNodeDialogState | null;
  title: string;
  pending: boolean;
  onTitleChange: (value: string) => void;
  onClose: () => void;
  onSubmit: (event: React.FormEvent) => void;
}) {
  const isMobile = useIsMobile();
  /** Заголовок модального окна в зависимости от режима (создание или переименование). */
  const heading =
    dialog?.mode === 'rename' ? t.rename : dialog?.kind === 'folder' ? t.newFolder : t.newPage;

  return (
    <Dialog open={dialog !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent onInteractOutside={(event) => event.preventDefault()} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{heading}</DialogTitle>
        </DialogHeader>
        <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col gap-4">
          <div data-mobile-form-body="">
            <Input
              autoFocus={!isMobile}
              value={title}
              onChange={(event) => onTitleChange(event.target.value)}
              placeholder={t.titlePlaceholder}
              required
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              {ui.common.cancel}
            </Button>
            <Button type="submit" disabled={pending || !title.trim()}>
              {dialog?.mode === 'rename' ? ui.common.save : ui.common.create}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Прокручивает контейнер статьи к заголовку с указанным `id` без коллизий вне статьи (#1917). */
export function scrollKbArticleToHeading(container: HTMLElement | null, slug: string): void {
  const target = container
    ? Array.from(container.querySelectorAll<HTMLElement>('[id]')).find((node) => node.id === slug)
    : document.getElementById(slug);
  if (!target) return;
  if (container && typeof container.scrollTo === 'function') {
    const top =
      target.getBoundingClientRect().top -
      container.getBoundingClientRect().top +
      container.scrollTop -
      24;
    container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    return;
  }
  target.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
}

/** Область чтения статьи базы знаний (папки работают как чистые контейнеры в дереве слева). */
export function KbPageReaderBody({
  page,
  onNavigatePage,
  followUrlHash = true,
  articleRef,
}: {
  page: KbPageDetail;
  onNavigatePage: (pageId: string) => void;
  /** Прокручивать ли к `#hash` из URL (выключается во встроенной БЗ внутри слайдера проекта, #1264). */
  followUrlHash?: boolean;
  /** Ref скролл-контейнера статьи для точной прокрутки по клику в оглавлении TOC (#1917). */
  articleRef?: RefObject<HTMLElement | null>;
}) {
  return (
    <article
      ref={articleRef}
      className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-4 md:px-6 md:py-6"
    >
      <div className="mx-auto max-w-3xl">
        <h1 className="mb-4 text-xl font-semibold tracking-tight text-foreground md:mb-5 md:text-2xl">
          {page.title}
        </h1>
        <KbMarkdownView
          markdown={page.contentMarkdown}
          attachments={page.attachments}
          onNavigatePage={onNavigatePage}
          followUrlHash={followUrlHash}
        />
      </div>
    </article>
  );
}

/** Предупреждающий баннер режима «Только чтение» для архивной базы или архивного проекта. */
export function KbReadOnlyBanner({
  reason,
  canRestoreSpace = false,
  restoringSpace = false,
  onRestoreSpace,
}: {
  reason: string | null | undefined;
  /** Показывать кнопку быстрого восстановления архивной БЗ для её управляющего (#1917). */
  canRestoreSpace?: boolean;
  restoringSpace?: boolean;
  onRestoreSpace?: () => void;
}) {
  const message =
    reason === 'project_archived'
      ? t.projectArchivedBanner
      : reason === 'space_archived'
        ? t.spaceArchivedBanner
        : null;
  if (!message) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-warning/40 bg-warning-soft px-4 py-2 text-xs text-foreground">
      <div className="flex items-center gap-2">
        <AlertTriangle className="size-3.5 shrink-0 text-warning" />
        <span>{message}</span>
      </div>
      {reason === 'space_archived' && canRestoreSpace && onRestoreSpace ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs"
          disabled={restoringSpace}
          onClick={onRestoreSpace}
        >
          <RotateCcw className="mr-1 size-3.5" />
          {t.restoreSpace}
        </Button>
      ) : null}
    </div>
  );
}

/** Скелетон загрузки дерева разделов в левой панели БЗ с шапкой `h-14` вровень с правой частью. */
export function KbTreeSkeleton() {
  return (
    <div className="flex h-full flex-col bg-card">
      <div className="flex h-14 shrink-0 items-center border-b border-border px-2.5">
        <Skeleton className="h-8 w-full" />
      </div>
      <div className="space-y-2 p-3">
        <Skeleton className="h-6 w-4/5" />
        <Skeleton className="h-6 w-3/4" />
      </div>
    </div>
  );
}

/** Скелетон загрузки текста статьи в центральной колонке БЗ. */
export function KbArticleSkeleton() {
  return (
    <div className="mx-auto w-full max-w-3xl space-y-4 p-4 md:p-8">
      <Skeleton className="h-8 w-2/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-5/6" />
    </div>
  );
}
