import type { ReactNode } from 'react';
import {
  Archive,
  ChevronRight,
  Copy,
  FileText,
  FolderTree,
  ListTree,
  MoreHorizontal,
  PanelRight,
  Pencil,
  Pin,
  PinOff,
  RotateCcw,
  Send,
  Settings2,
  Trash2,
} from 'lucide-react';
import { ui, type KbPageDetail } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { NodeChip } from '@nodus/ui/components/node-chip';
import { toast } from 'sonner';

const t = ui.kb;

/** Параметры верхней панели карточки статьи/папки (`KbArticleHeader`). */
export interface KbArticleHeaderProps {
  /** Текущая статья или `null`, когда статья грузится либо база пуста (шапка не перемонтируется). */
  page: KbPageDetail | null;
  spaceName?: string;
  editing: boolean;
  rightOpen: boolean;
  /** Блокирует кнопки действий шапки, пока поверх устаревшего `placeholderData` грузится новая статья (#1215). */
  actionsDisabled?: boolean;
  /** Кликабельный переключатель базы знаний — первый узел хлебных крошек шапки. */
  spaceSwitcher?: ReactNode;
  /** Мобильный режим чтения (`< 768px`, #1283): кнопка «Разделы», только чтение и оглавление. */
  mobileMode?: boolean;
  /** Открыть мобильную шторку дерева разделов. */
  onOpenMobileTree?: () => void;
  onSelectBreadcrumb: (pageId: string) => void;
  onStartEdit: () => void;
  onPublishToggle: () => void;
  onTogglePin: () => void;
  onToggleRightPanel: () => void;
  onArchive: () => void;
  onRestore: () => void;
  onDelete: () => void;
  onOpenSpaceSettings?: () => void;
}

/**
 * Верхняя панель центральной зоны БЗ (#1208) с канонической высотой `h-14` (56px),
 * совпадающей по горизонтальному бордюру с шапкой `[Поиск… | +]` слева и правой панелью.
 * Монтируется постоянно (в т.ч. во время загрузки статьи), чтобы выпадающий переключатель базы не закрывался.
 */
export function KbArticleHeader({
  page,
  spaceName,
  editing,
  rightOpen,
  actionsDisabled = false,
  spaceSwitcher,
  mobileMode = false,
  onOpenMobileTree,
  onSelectBreadcrumb,
  onStartEdit,
  onPublishToggle,
  onTogglePin,
  onToggleRightPanel,
  onArchive,
  onRestore,
  onDelete,
  onOpenSpaceSettings,
}: KbArticleHeaderProps) {
  const canEdit = !mobileMode && Boolean(page && page.access.canEdit && page.status !== 'archived');
  const showArchivedDelete =
    !mobileMode && Boolean(page && page.access.canEdit && page.status === 'archived');
  const showSpaceSettings = !mobileMode && Boolean(page?.access.canManage && onOpenSpaceSettings);
  const hasSecondaryActions = canEdit || showArchivedDelete || showSpaceSettings;

  /** Копирует постоянную ссылку на текущую статью в буфер обмена. */
  const copyLink = () => {
    if (!page) return;
    const url = `${window.location.origin}/company/kb/pages/${page.id}`;
    void navigator.clipboard
      .writeText(url)
      .then(() => toast.success(t.linkCopied))
      .catch(() => undefined);
  };

  return (
    <header className="@container flex h-14 shrink-0 flex-nowrap items-center justify-between gap-2 border-b border-border bg-card px-3">
      <nav
        aria-label={t.treeSection}
        className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-xs text-muted-foreground"
      >
        {mobileMode && onOpenMobileTree ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onOpenMobileTree}
            className="h-9 shrink-0 gap-1.5 px-2.5 text-xs font-medium text-foreground"
          >
            <FolderTree className="size-4" strokeWidth={1.75} />
            <span>{ui.mobile.kb.sections}</span>
          </Button>
        ) : null}
        {spaceSwitcher ?? (
          <span className="min-w-0 truncate px-1 text-sm font-semibold text-foreground">
            {page?.spaceName ?? spaceName ?? '…'}
          </span>
        )}
        {/* Второстепенная цепочка крошек скрывается при узкой шапке (например, 3 колонки на 1440px), чтобы не резать название базы. */}
        {page?.breadcrumbs.map((crumb) => (
          <span key={crumb.id} className="hidden min-w-0 items-center gap-1 @min-[540px]:flex">
            <ChevronRight className="size-3.5 shrink-0 opacity-60" />
            {crumb.kind === 'folder' ? (
              <span className="truncate font-medium text-muted-foreground">{crumb.title}</span>
            ) : (
              <button
                type="button"
                onClick={() => onSelectBreadcrumb(crumb.id)}
                className="truncate font-medium transition-colors hover:text-foreground hover:underline"
              >
                {crumb.title}
              </button>
            )}
          </span>
        ))}
      </nav>

      {page ? (
        <div className="flex shrink-0 items-center gap-1.5">
          {page.status === 'draft' ? <NodeChip tone="warning">{t.status.draft}</NodeChip> : null}
          {page.status === 'archived' ? (
            <NodeChip tone="muted">{t.status.archived}</NodeChip>
          ) : null}

          {page.access.readOnlyReason === 'project_archived' ? (
            <NodeChip tone="muted">{t.readOnlyBadge}</NodeChip>
          ) : null}

          {!editing && canEdit && page.kind === 'page' && page.status === 'draft' ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={actionsDisabled}
              onClick={onPublishToggle}
            >
              <Send className="mr-1.5 size-3.5" />
              {t.publish}
            </Button>
          ) : null}

          {!editing && canEdit ? (
            <Button type="button" size="sm" disabled={actionsDisabled} onClick={onStartEdit}>
              <Pencil className="mr-1.5 size-3.5" />
              {t.edit}
            </Button>
          ) : null}

          {!editing && showArchivedDelete ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={actionsDisabled}
              onClick={onRestore}
            >
              <RotateCcw className="mr-1.5 size-3.5" />
              {t.restorePage}
            </Button>
          ) : null}

          {!editing ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={actionsDisabled}
                  aria-label={ui.common.rowMenu}
                  className="size-8"
                >
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem onSelect={copyLink}>
                  <Copy className="size-4" />
                  {t.copyLink}
                </DropdownMenuItem>
                {hasSecondaryActions ? <DropdownMenuSeparator /> : null}
                {canEdit ? (
                  <>
                    <DropdownMenuItem onSelect={onTogglePin}>
                      {page.isPinned ? <PinOff className="size-4" /> : <Pin className="size-4" />}
                      {page.isPinned ? t.unpinPage : t.pinPage}
                    </DropdownMenuItem>
                    {page.kind === 'page' && page.status === 'published' ? (
                      <DropdownMenuItem onSelect={onPublishToggle}>
                        <FileText className="size-4" />
                        {t.unpublish}
                      </DropdownMenuItem>
                    ) : null}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={onArchive}>
                      <Archive className="size-4" />
                      {t.archivePage}
                    </DropdownMenuItem>
                    {page.status === 'draft' ? (
                      <DropdownMenuItem className="text-danger" onSelect={onDelete}>
                        <Trash2 className="size-4" />
                        {t.deleteDraft}
                      </DropdownMenuItem>
                    ) : null}
                  </>
                ) : null}
                {showArchivedDelete ? (
                  <DropdownMenuItem className="text-danger" onSelect={onDelete}>
                    <Trash2 className="size-4" />
                    {t.deleteForever}
                  </DropdownMenuItem>
                ) : null}
                {showSpaceSettings ? (
                  <>
                    {canEdit || showArchivedDelete ? <DropdownMenuSeparator /> : null}
                    <DropdownMenuItem onSelect={onOpenSpaceSettings}>
                      <Settings2 className="size-4" />
                      {t.editSpace}
                    </DropdownMenuItem>
                  </>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}

          {!editing && page.kind === 'page' ? (
            <>
              <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
              <Button
                type="button"
                variant={rightOpen ? 'secondary' : 'ghost'}
                size={mobileMode ? 'sm' : 'icon'}
                title={mobileMode ? ui.mobile.kb.outline : t.articlePanel}
                aria-label={mobileMode ? ui.mobile.kb.outline : t.articlePanel}
                aria-pressed={rightOpen}
                className={mobileMode ? 'h-9 gap-1.5 px-2.5 text-xs font-medium' : 'size-8'}
                onClick={onToggleRightPanel}
              >
                {mobileMode ? (
                  <>
                    <ListTree className="size-4" />
                    <span>{ui.mobile.kb.outline}</span>
                  </>
                ) : (
                  <PanelRight className="size-4" />
                )}
              </Button>
            </>
          ) : null}
        </div>
      ) : null}
    </header>
  );
}
