import type { PollView } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { MoreHorizontal, Pencil, Trash2, Undo2 } from 'lucide-react';
import { Button } from '@nodus/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@nodus/ui/components/dropdown-menu';

import { useDeleteDialog, usePollDialog } from './dialog-stores.js';
import { usePollWithdraw } from './poll-mutations.js';

/**
 * Три точки опроса (#1121): действия автора/админа и отмена своего голоса.
 * Кнопка «Изменить голос» убрана — изменение идёт через отмену голоса и
 * повторное голосование (для нескольких ответов); одиночный выбор по-прежнему
 * меняется нажатием варианта.
 */
export function PollCardMenu({
  conversationId,
  messageId,
  poll,
  closedNow,
}: {
  conversationId: string;
  messageId: string;
  poll: PollView;
  closedNow: boolean;
}) {
  const withdraw = usePollWithdraw(conversationId);
  const canEdit = poll.canEdit;
  const canDelete = poll.canClose;
  const canWithdraw = poll.myOptionIds.length > 0 && poll.canVote && !closedNow;
  if (!canEdit && !canDelete && !canWithdraw) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7 shrink-0 text-current/60 hover:bg-current/10 hover:text-current"
          aria-label={ui.chat.poll.menu}
          title={ui.chat.poll.menu}
        >
          <MoreHorizontal className="size-4" strokeWidth={2} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        {canEdit ? (
          <DropdownMenuItem
            onSelect={() => usePollDialog.getState().openEdit(conversationId, messageId, poll)}
          >
            <Pencil className="size-4" strokeWidth={1.75} />
            {ui.chat.menu.edit}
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
            {canEdit || canWithdraw ? <DropdownMenuSeparator /> : null}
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
