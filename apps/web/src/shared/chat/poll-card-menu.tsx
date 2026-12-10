import type { PollView } from '@nodus/contracts';
import { Permission, ui } from '@nodus/contracts';
import { Download, Flag, MoreHorizontal, Pencil, Trash2, Undo2 } from 'lucide-react';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';

import { useAuthStore } from '../auth-store.js';
import { useDeleteDialog, usePollDialog } from './dialog-stores.js';
import { usePollWithdraw } from './poll-mutations.js';

/**
 * Три точки опроса (#1121): всё управление карточкой — редактировать,
 * завершить, Excel, отменить свой голос и удалить. Кнопки «Изменить голос»,
 * «Завершить» и «Скачать Excel» в подвале карточки больше не дублируются.
 */
export function PollCardMenu({
  conversationId,
  messageId,
  poll,
  closedNow,
  disabled,
  onClose,
  onExport,
  exportPending,
}: {
  conversationId: string;
  messageId: string;
  poll: PollView;
  closedNow: boolean;
  disabled?: boolean;
  onClose: () => void;
  onExport: () => void;
  exportPending: boolean;
}) {
  const withdraw = usePollWithdraw(conversationId);
  // Удаление — общая модерация сообщений (#245): глобальный CHAT_MODERATE
  // тоже может убрать опрос. Роли owner/admin беседы уже в poll.canClose.
  const permissions = useAuthStore((s) => s.user?.permissions);
  const canModerate = (permissions ?? []).includes(Permission.CHAT_MODERATE);
  const canEdit = poll.canEdit && !closedNow;
  const canClose = poll.canClose && !closedNow;
  const canExport = poll.canExport;
  const canDelete = poll.canClose || canModerate;
  const canWithdraw = poll.myOptionIds.length > 0 && poll.canVote && !closedNow;
  if (!canEdit && !canClose && !canExport && !canDelete && !canWithdraw) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          disabled={disabled}
          className="size-[1.4rem] shrink-0 text-current/60 hover:bg-current/10 hover:text-current"
          aria-label={ui.chat.poll.menu}
          title={ui.chat.poll.menu}
        >
          <MoreHorizontal className="size-4" strokeWidth={2} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {canEdit ? (
          <DropdownMenuItem
            onSelect={() => usePollDialog.getState().openEdit(conversationId, messageId, poll)}
          >
            <Pencil className="size-4" strokeWidth={1.75} />
            {ui.chat.menu.edit}
          </DropdownMenuItem>
        ) : null}
        {canClose ? (
          <DropdownMenuItem onSelect={onClose}>
            <Flag className="size-4" strokeWidth={1.75} />
            {ui.chat.poll.closePoll}
          </DropdownMenuItem>
        ) : null}
        {canExport ? (
          <DropdownMenuItem disabled={exportPending} onSelect={onExport}>
            <Download className="size-4" strokeWidth={1.75} />
            {exportPending ? ui.chat.poll.exportProgress : ui.chat.poll.export}
          </DropdownMenuItem>
        ) : null}
        {canWithdraw ? (
          <DropdownMenuItem
            disabled={withdraw.isPending}
            onSelect={() => withdraw.mutate({ messageId })}
          >
            <Undo2 className="size-4" strokeWidth={1.75} />
            {ui.chat.poll.withdrawVote}
          </DropdownMenuItem>
        ) : null}
        {canDelete ? (
          <>
            {canEdit || canClose || canExport || canWithdraw ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => useDeleteDialog.getState().ask(conversationId, [messageId], 'poll')}
            >
              <Trash2 className="size-4" strokeWidth={1.75} />
              {ui.chat.poll.deletePoll}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
