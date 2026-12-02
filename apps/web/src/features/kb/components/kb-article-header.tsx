import {
  Archive,
  ChevronRight,
  Copy,
  FileText,
  Folder,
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
  page: KbPageDetail;
  editing: boolean;
  rightOpen: boolean;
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
 * Верхняя панель карточки статьи/папки (#1208) с фиксированной высотой `h-12` (48px),
 * совпадающей по горизонтальному бордюру с шапкой дерева и правой панели.
 * Показывает только родительский путь (без дублирования заголовка `h1`) и главные действия.
 */
export function KbArticleHeader({
  page,
  editing,
  rightOpen,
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
  const canEdit = page.access.canEdit && page.status !== 'archived';
  const showArchivedDelete = page.access.canEdit && page.status === 'archived';
  const showSpaceSettings = Boolean(page.access.canManage && onOpenSpaceSettings);
  const hasSecondaryActions = canEdit || showArchivedDelete || showSpaceSettings;

  /** Копирует постоянную ссылку на текущую статью в буфер обмена. */
  const copyLink = () => {
    const url = `${window.location.origin}/kb/pages/${page.id}`;
    void navigator.clipboard
      .writeText(url)
      .then(() => toast.success(t.linkCopied))
      .catch(() => undefined);
  };

  return (
    <header className="flex h-12 shrink-0 flex-nowrap items-center justify-between gap-2 border-b border-border bg-card px-4">
      <nav
        aria-label={t.treeSection}
        className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-xs text-muted-foreground"
      >
        {page.breadcrumbs.length > 0 ? (
          page.breadcrumbs.map((crumb, index) => (
            <span key={crumb.id} className="flex min-w-0 items-center gap-1.5">
              {index === 0 ? (
                crumb.kind === 'folder' ? (
                  <Folder className="size-3.5 shrink-0 opacity-70" />
                ) : (
                  <FileText className="size-3.5 shrink-0 opacity-70" />
                )
              ) : (
                <ChevronRight className="size-3.5 shrink-0 opacity-60" />
              )}
              <button
                type="button"
                onClick={() => onSelectBreadcrumb(crumb.id)}
                className="truncate font-medium transition-colors hover:text-foreground hover:underline"
              >
                {crumb.title}
              </button>
            </span>
          ))
        ) : (
          <span className="truncate font-medium text-muted-foreground">{page.spaceName}</span>
        )}
      </nav>

      <div className="flex shrink-0 items-center gap-1.5">
        {page.status === 'draft' ? <NodeChip tone="warning">{t.status.draft}</NodeChip> : null}
        {page.status === 'archived' ? <NodeChip tone="muted">{t.status.archived}</NodeChip> : null}

        {page.access.readOnlyReason === 'project_archived' ? (
          <NodeChip tone="muted">{t.readOnlyBadge}</NodeChip>
        ) : null}

        {!editing && canEdit && page.kind === 'page' && page.status === 'draft' ? (
          <Button type="button" variant="outline" size="sm" onClick={onPublishToggle}>
            <Send className="mr-1.5 size-3.5" />
            {t.publish}
          </Button>
        ) : null}

        {!editing && canEdit ? (
          <Button type="button" size="sm" onClick={onStartEdit}>
            <Pencil className="mr-1.5 size-3.5" />
            {t.edit}
          </Button>
        ) : null}

        {!editing && showArchivedDelete ? (
          <Button type="button" variant="outline" size="sm" onClick={onRestore}>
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
              size="icon"
              title={t.articlePanel}
              aria-label={t.articlePanel}
              aria-pressed={rightOpen}
              className="size-8"
              onClick={onToggleRightPanel}
            >
              <PanelRight className="size-4" />
            </Button>
          </>
        ) : null}
      </div>
    </header>
  );
}
