import { useEffect, useId, useState } from 'react';
import { ui, type ConversationListItem } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Checkbox } from '@nodus/ui/components/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@nodus/ui/components/dialog';

import { useAuthStore } from '../auth-store.js';
import { conversationTitle } from './conversations.js';
import { useDeleteConversation, useLeaveConversation } from './manage-api.js';

/**
 * Диалог подтверждения самостоятельного выхода из группового чата или канала (#1687).
 * Предупреждает владельца, что его права автоматически перейдут другому участнику.
 */
export function LeaveConversationDialog({
  conversation,
  open,
  onOpenChange,
  onCompleted,
}: {
  conversation: ConversationListItem;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Вызывается после успешного выхода (например, чтобы закрыть открытый чат). */
  onCompleted?: () => void;
}) {
  const leave = useLeaveConversation();
  const isChannel = conversation.type === 'project_channel';
  const isOwner = conversation.myRole === 'owner';

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen && leave.isPending) return;
    onOpenChange(nextOpen);
  }

  function confirm() {
    leave.mutate(
      { id: conversation.id, isChannel },
      {
        onSuccess: () => {
          onOpenChange(false);
          onCompleted?.();
        },
      },
    );
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {isChannel ? ui.chat.leaveChannelConfirmTitle : ui.chat.leaveChatConfirmTitle}
          </DialogTitle>
          <DialogDescription>
            {isChannel ? ui.chat.leaveChannelConfirmBody : ui.chat.leaveChatConfirmBody}
          </DialogDescription>
          {isOwner ? (
            <p className="text-sm text-muted-foreground">{ui.chat.leaveChatOwnerHint}</p>
          ) : null}
        </DialogHeader>
        <DialogFooter>
          <Button
            variant="ghost"
            onClick={() => handleOpenChange(false)}
            disabled={leave.isPending}
          >
            {ui.common.cancel}
          </Button>
          <Button variant="destructive" onClick={confirm} disabled={leave.isPending}>
            {isChannel ? ui.chat.leaveChannel : ui.chat.leaveChat}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Диалог подтверждения полного удаления чата или канала владельцем или администратором (#1688, #1876).
 * Для защиты от случайного нажатия кнопка удаления активна только после явной
 * отметки галочки необратимости; состояние сбрасывается при смене беседы.
 */
export function AdminDeleteConversationDialog({
  conversation,
  open,
  onOpenChange,
  onCompleted,
}: {
  conversation: ConversationListItem;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Вызывается после успешного удаления (например, чтобы закрыть открытый чат). */
  onCompleted?: () => void;
}) {
  const meId = useAuthStore((s) => s.user?.id);
  const remove = useDeleteConversation();
  const [acknowledged, setAcknowledged] = useState(false);
  const checkboxId = useId();
  const isChannel = conversation.type === 'project_channel';
  const title = conversationTitle(conversation, meId);

  useEffect(() => {
    setAcknowledged(false);
  }, [conversation.id]);

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen && remove.isPending) return;
    if (!nextOpen) setAcknowledged(false);
    onOpenChange(nextOpen);
  }

  function confirm() {
    if (!acknowledged) return;
    remove.mutate(
      { id: conversation.id, isChannel },
      {
        onSuccess: () => {
          setAcknowledged(false);
          onOpenChange(false);
          onCompleted?.();
        },
      },
    );
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md" onInteractOutside={(e) => e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>
            {isChannel ? ui.chat.adminDeleteChannelConfirmTitle : ui.chat.adminDeleteConfirmTitle}
          </DialogTitle>
          <DialogDescription>
            {title ? `«${title}». ` : ''}
            {isChannel ? ui.chat.adminDeleteChannelConfirmBody : ui.chat.adminDeleteConfirmBody}
          </DialogDescription>
        </DialogHeader>
        <label
          htmlFor={checkboxId}
          className="flex cursor-pointer items-start gap-2.5 rounded-lg bg-muted/40 p-3 text-sm leading-snug text-foreground select-none"
        >
          <Checkbox
            id={checkboxId}
            checked={acknowledged}
            disabled={remove.isPending}
            onCheckedChange={(checked) => setAcknowledged(checked === true)}
            className="mt-0.5 shrink-0"
          />
          <span>
            {isChannel ? ui.chat.adminDeleteChannelConfirmAck : ui.chat.adminDeleteConfirmAck}
          </span>
        </label>
        <DialogFooter>
          <Button
            variant="ghost"
            onClick={() => handleOpenChange(false)}
            disabled={remove.isPending}
          >
            {ui.common.cancel}
          </Button>
          <Button
            variant="destructive"
            onClick={confirm}
            disabled={!acknowledged || remove.isPending}
          >
            {ui.chat.adminDeleteSubmit}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
