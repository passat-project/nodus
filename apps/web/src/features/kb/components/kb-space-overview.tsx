import type { ReactNode } from 'react';
import { AlertTriangle, FilePlus2, FolderPlus, Pin, Settings2 } from 'lucide-react';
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
import { KbMarkdownView } from './kb-markdown-view.js';

const t = ui.kb;

/**
 * Экран обзора базы знаний (когда не выбрана статья) и модальный диалог создания узла (#1208).
 * Вынесены из `kb-space-workspace.tsx` по правилу I5 (≤ 300 строк).
 */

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
    <div className="flex flex-1 flex-col items-center justify-center p-8 text-center">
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

/** Диалог создания новой папки или статьи в базе знаний. */
export function KbCreateNodeDialog({
  kind,
  title,
  pending,
  onTitleChange,
  onClose,
  onSubmit,
}: {
  kind: 'folder' | 'page' | null;
  title: string;
  pending: boolean;
  onTitleChange: (value: string) => void;
  onClose: () => void;
  onSubmit: (event: React.FormEvent) => void;
}) {
  return (
    <Dialog open={kind !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent onInteractOutside={(event) => event.preventDefault()} className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{kind === 'folder' ? t.newFolder : t.newPage}</DialogTitle>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-4">
          <Input
            autoFocus
            value={title}
            onChange={(event) => onTitleChange(event.target.value)}
            placeholder={t.titlePlaceholder}
            required
          />
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              {ui.common.cancel}
            </Button>
            <Button type="submit" disabled={pending || !title.trim()}>
              {ui.common.create}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Верхняя шапка пустой/обзорной базы знаний (`h-14`, 56px), совпадающая по линии
 * с шапкой `[Поиск… | +]` слева: гарантирует доступ к переключателю баз и настройкам,
 * даже когда в текущей базе ещё нет ни одной статьи.
 */
export function KbSpaceEmptyHeader({
  space,
  spaceSwitcher,
  headerExtra,
  onOpenSettings,
}: {
  space: KbSpaceDetail | undefined;
  spaceSwitcher?: ReactNode;
  headerExtra?: ReactNode;
  onOpenSettings: () => void;
}) {
  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-border bg-card px-3">
      <div className="flex min-w-0 flex-1 items-center gap-1">
        {spaceSwitcher ? (
          spaceSwitcher
        ) : (
          <span
            title={space?.name}
            className="min-w-0 truncate px-1 text-sm font-semibold text-foreground"
          >
            {space?.name ?? '…'}
          </span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {headerExtra}
        {space?.access.canManage ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title={t.editSpace}
            aria-label={t.editSpace}
            className="size-8"
            onClick={onOpenSettings}
          >
            <Settings2 className="size-4" />
          </Button>
        ) : null}
      </div>
    </header>
  );
}

/** Область чтения статьи или заглушки папки с быстрыми кнопками добавления вложенных узлов. */
export function KbPageReaderBody({
  page,
  canEdit,
  onCreateChild,
  onNavigatePage,
}: {
  page: KbPageDetail;
  canEdit: boolean;
  onCreateChild: (kind: 'folder' | 'page', parentId: string) => void;
  onNavigatePage: (pageId: string) => void;
}) {
  return (
    <article className="min-h-0 min-w-0 flex-1 overflow-y-auto px-6 py-6">
      <div className="mx-auto max-w-3xl">
        <h1 className="mb-5 text-2xl font-semibold tracking-tight text-foreground">{page.title}</h1>
        {page.kind === 'folder' ? (
          <div className="space-y-5">
            {page.contentMarkdown.trim() ? (
              <KbMarkdownView
                markdown={page.contentMarkdown}
                attachments={page.attachments}
                onNavigatePage={onNavigatePage}
              />
            ) : (
              <div className="rounded-xl border border-border bg-muted/30 p-5 text-sm text-muted-foreground">
                <p>{t.folderEmptyBody}</p>
              </div>
            )}
            {canEdit ? (
              <div className="flex flex-wrap gap-2">
                <Button type="button" size="sm" onClick={() => onCreateChild('page', page.id)}>
                  <FilePlus2 className="mr-1.5 size-4" />
                  {t.newChildPage}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onCreateChild('folder', page.id)}
                >
                  <FolderPlus className="mr-1.5 size-4" />
                  {t.newChildFolder}
                </Button>
              </div>
            ) : null}
          </div>
        ) : (
          <KbMarkdownView
            markdown={page.contentMarkdown}
            attachments={page.attachments}
            onNavigatePage={onNavigatePage}
          />
        )}
      </div>
    </article>
  );
}

/** Предупреждающий баннер режима «Только чтение» для архивной базы или архивного проекта. */
export function KbReadOnlyBanner({ reason }: { reason: string | null | undefined }) {
  const message =
    reason === 'project_archived'
      ? t.projectArchivedBanner
      : reason === 'space_archived'
        ? t.spaceArchivedBanner
        : null;
  if (!message) return null;
  return (
    <div className="flex items-center gap-2 border-b border-warning/40 bg-warning-soft px-4 py-2 text-xs text-foreground">
      <AlertTriangle className="size-3.5 shrink-0 text-warning" />
      <span>{message}</span>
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
    <div className="mx-auto w-full max-w-3xl space-y-4 p-8">
      <Skeleton className="h-8 w-2/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-4 w-5/6" />
    </div>
  );
}
