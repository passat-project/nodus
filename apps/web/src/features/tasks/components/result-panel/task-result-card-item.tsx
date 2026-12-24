import { BadgeCheck, MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { ui, type ChatMessage, type TaskResult } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';
import { cn } from '@nodus/ui/lib/utils';

import { formatDateTime, withoutPatronymic } from '../../../../shared/lib/format.js';
import { TaskResultView } from '../../../../shared/tasks/task-result-view.js';
import { PersonAvatar } from '../../../../shared/ui/person-avatar.js';
import { UserDeactivatedBadge } from '../../../../shared/ui/user-deactivated-badge.js';

/**
 * Единая карточка одной записи итога задачи (#1848):
 * используется и в верхней секции карточки задачи (последний актуальный итог),
 * и в парящей панели «Все результаты» (отдельные карточки по датам).
 */
export function TaskResultCardItem({
  result,
  conversationId,
  prefetchedMessages,
  highlighted = false,
  onOpenChat,
  onEdit,
  onDelete,
  isDeleting = false,
}: {
  result: TaskResult;
  conversationId: string | null;
  /** Предзагруженная батч-карта сообщений чата (из списка «Все результаты», 0 N+1). */
  prefetchedMessages?: ReadonlyMap<string, ChatMessage>;
  /** Мягкое выделение последнего (актуального) итога в карточке задачи. */
  highlighted?: boolean;
  /** Активирует вкладку чата при переходе к сообщению-источнику. */
  onOpenChat?: () => void;
  /** Открывает редактор выбранного итога. */
  onEdit?: (result: TaskResult, trigger: HTMLElement | null) => void;
  /** Подтверждённое удаление итога. */
  onDelete?: (resultId: string) => void;
  isDeleting?: boolean;
}) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const canEdit = Boolean(result.canEdit && onEdit);
  const canDelete = Boolean(result.canDelete && onDelete);
  const hasMenu = canEdit || canDelete;

  return (
    <>
      <article
        data-slot="task-result-card"
        className={cn(
          'rounded-xl border px-3.5 py-3 transition-colors',
          highlighted
            ? 'border-success/30 bg-success-soft/25 dark:border-success/25 dark:bg-success-soft/15'
            : 'border-border bg-muted/20',
        )}
      >
        {/* Шапка карточки итога: дата/время + пометка правки + меню действий «…» */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground">
            <BadgeCheck className="size-4 shrink-0 text-success" strokeWidth={1.75} aria-hidden />
            <span className="tabular-nums">
              {ui.tasks.resultFromPrefix} {formatDateTime(result.createdAt)}
            </span>
            {result.updatedAt ? (
              <span className="text-label-xs font-normal text-muted-foreground">
                ({ui.tasks.resultEdited})
              </span>
            ) : null}
          </div>

          {hasMenu ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={ui.tasks.resultActionsLabel}
                  title={ui.tasks.resultActionsLabel}
                  className="-mr-1 shrink-0 text-muted-foreground hover:text-foreground"
                >
                  <MoreHorizontal className="size-4" strokeWidth={1.75} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-auto min-w-44"
                onCloseAutoFocus={(event) => event.preventDefault()}
              >
                {canEdit ? (
                  <DropdownMenuItem
                    onSelect={(event) =>
                      onEdit?.(result, event.currentTarget as HTMLElement | null)
                    }
                  >
                    <Pencil className="size-4 text-muted-foreground" strokeWidth={1.75} />
                    <span>{ui.tasks.resultEdit}</span>
                  </DropdownMenuItem>
                ) : null}
                {canDelete ? (
                  <DropdownMenuItem variant="destructive" onSelect={() => setConfirmOpen(true)}>
                    <Trash2 className="size-4" strokeWidth={1.75} />
                    <span>{ui.tasks.resultDelete}</span>
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>

        {/* Автор итога с аватаром */}
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
          <PersonAvatar
            name={result.author.displayName}
            avatarUrl={result.author.avatarUrl}
            className="size-5 shrink-0"
          />
          <span className="font-medium text-foreground/90">
            {withoutPatronymic(result.author.displayName)}
          </span>
          <UserDeactivatedBadge user={result.author} />
        </div>

        {/* Форматированный текст (без сырого Markdown), ссылка на сообщение и плитки файлов */}
        <TaskResultView
          result={result}
          conversationId={conversationId}
          prefetchedMessages={prefetchedMessages}
          onOpenChat={onOpenChat}
          className="mt-2.5"
        />
      </article>

      {canDelete ? (
        <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
          <DialogContent className="max-w-sm">
            <DialogHeader>
              <DialogTitle>{ui.tasks.resultDeleteConfirmTitle}</DialogTitle>
              <DialogDescription>{ui.tasks.resultDeleteConfirmText}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setConfirmOpen(false)}>
                {ui.common.cancel}
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={isDeleting}
                onClick={() => {
                  onDelete?.(result.id);
                  setConfirmOpen(false);
                }}
              >
                {ui.tasks.resultDelete}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}
