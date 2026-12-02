import {
  Archive,
  ChevronRight,
  Copy,
  FileText,
  Folder,
  History,
  ListTree,
  MoreHorizontal,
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
import { toast } from 'sonner';

import { NodeChip } from '@nodus/ui/components/node-chip';

const t = ui.kb;

export interface KbArticleHeaderProps {
  page: KbPageDetail;
  editing: boolean;
  rightOpen: boolean;
  rightTab: 'toc' | 'revisions';
  onSelectBreadcrumb: (pageId: string) => void;
  onStartEdit: () => void;
  onPublishToggle: () => void;
  onTogglePin: () => void;
  onToggleRightPanel: (tab: 'toc' | 'revisions') => void;
  onArchive: () => void;
  onRestore: () => void;
  onDelete: () => void;
  onOpenSpaceSettings?: () => void;
}

/**
 * Верхняя панель карточки статьи/папки (#1208):
 * хлебные крошки пути, статус-чип, закрепление, копирование постоянной ссылки,
 * переключение оглавления/истории версий, кнопка правки и меню жизненного цикла.
 */
export function KbArticleHeader({
  page,
  editing,
  rightOpen,
  rightTab,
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
  const statusTone =
    page.status === 'published' ? 'success' : page.status === 'draft' ? 'warning' : 'muted';

  const copyLink = () => {
    const url = `${window.location.origin}/kb/pages/${page.id}`;
    void navigator.clipboard
      .writeText(url)
      .then(() => toast.success(t.linkCopied))
      .catch(() => undefined);
  };

  return (
    <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-5 py-2.5">
      <div className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground">
        <span className="truncate font-medium text-foreground/80">{page.spaceName}</span>
        {page.breadcrumbs.map((crumb) => (
          <span key={crumb.id} className="flex min-w-0 items-center gap-1">
            <ChevronRight className="size-3.5 shrink-0 opacity-60" />
            <button
              type="button"
              onClick={() => onSelectBreadcrumb(crumb.id)}
              className="max-w-36 truncate hover:text-foreground hover:underline"
            >
              {crumb.title}
            </button>
          </span>
        ))}
        <ChevronRight className="size-3.5 shrink-0 opacity-60" />
        <span className="flex min-w-0 items-center gap-1 text-foreground">
          {page.kind === 'folder' ? (
            <Folder className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <FileText className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate font-medium">{page.title}</span>
        </span>
      </div>

      <div className="flex items-center gap-1.5">
        <NodeChip tone={statusTone}>{t.status[page.status]}</NodeChip>

        {page.access.readOnlyReason === 'project_archived' ? (
          <NodeChip tone="muted">{t.readOnlyBadge}</NodeChip>
        ) : null}

        <Button
          type="button"
          variant="ghost"
          size="icon"
          title={t.copyLink}
          aria-label={t.copyLink}
          className="size-8"
          onClick={copyLink}
        >
          <Copy className="size-4" />
        </Button>

        {page.kind === 'page' ? (
          <>
            <Button
              type="button"
              variant={rightOpen && rightTab === 'toc' ? 'secondary' : 'ghost'}
              size="icon"
              title={t.toc}
              aria-label={t.toc}
              className="size-8"
              onClick={() => onToggleRightPanel('toc')}
            >
              <ListTree className="size-4" />
            </Button>
            <Button
              type="button"
              variant={rightOpen && rightTab === 'revisions' ? 'secondary' : 'ghost'}
              size="icon"
              title={t.revisions}
              aria-label={t.revisions}
              className="size-8"
              onClick={() => onToggleRightPanel('revisions')}
            >
              <History className="size-4" />
            </Button>
          </>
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

        {!editing && page.access.canEdit && page.status === 'archived' ? (
          <Button type="button" variant="outline" size="sm" onClick={onRestore}>
            <RotateCcw className="mr-1.5 size-3.5" />
            {t.restorePage}
          </Button>
        ) : null}

        {!editing && (page.access.canEdit || page.access.canManage) ? (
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
              {page.access.canEdit && page.status === 'archived' ? (
                <DropdownMenuItem className="text-danger" onSelect={onDelete}>
                  <Trash2 className="size-4" />
                  {t.deleteForever}
                </DropdownMenuItem>
              ) : null}
              {page.access.canManage && onOpenSpaceSettings ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={onOpenSpaceSettings}>
                    <Settings2 className="size-4" />
                    {t.editSpace}
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </div>
    </header>
  );
}
