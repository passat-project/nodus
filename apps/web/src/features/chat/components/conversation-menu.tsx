import { lazy, Suspense, useState, type ReactNode } from 'react';
import { BellOff, BellRing, Clock, EyeOff, LogOut, Pin, PinOff } from 'lucide-react';
import { toast } from 'sonner';
import type { ConversationListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from '@nodus/ui/components/context-menu';

import { canLeaveConversation } from '../../../shared/chat/conversations.js';
import { useLongPress } from '../../../shared/lib/use-long-press.js';
import { useIsTouchOrMobile } from '../../../shared/lib/use-mobile.js';
import { AdaptiveSheet } from '../../../shared/ui/adaptive-sheet.js';
import { useUpdateConversation } from '../api/chat-api.js';

/** Ленивая загрузка диалога выхода из чата, чтобы не раздувать стартовый бандл. */
const LeaveConversationDialog = lazy(() =>
  import('../../../shared/chat/chat-confirm-dialogs.js').then((m) => ({
    default: m.LeaveConversationDialog,
  })),
);

/**
 * Контекстное меню беседы (ПКМ по строке списка, реф Битрикс24, вердикт
 * владельца 14.09.2026): «Посмотреть позже» / закрепить / выключить звук /
 * скрыть. Порядок пунктов — как в рефе; состояния читаются на строке
 * (глифы и счётчик), меню отражает текущее состояние глаголом
 * (Закрепить ⇄ Открепить, Выключить ⇄ Включить звук).
 */
export function ConversationMenu({
  conversation,
  children,
}: {
  conversation: ConversationListItem;
  children: ReactNode;
}) {
  const update = useUpdateConversation();
  const isTouchOrMobile = useIsTouchOrMobile();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const canLeave = canLeaveConversation(conversation);
  const leaveLabel =
    conversation.type === 'project_channel' ? ui.chat.leaveChannel : ui.chat.leaveChat;

  const longPress = useLongPress(() => setSheetOpen(true), {
    enabled: isTouchOrMobile,
  });

  function patch(body: Parameters<typeof update.mutate>[0]['body']) {
    update.mutate({ id: conversation.id, body });
  }
  // #1092: скрытие не выглядит удалением — подсказка, как вернуть, и отмена.
  function hide() {
    update.mutate(
      { id: conversation.id, body: { hidden: true } },
      {
        onSuccess: () =>
          toast(ui.chat.convHiddenToast, {
            action: { label: ui.chat.convHiddenUndo, onClick: () => patch({ hidden: false }) },
          }),
      },
    );
  }

  return (
    <>
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <span className="block" {...(isTouchOrMobile ? longPress : undefined)}>
            {children}
          </span>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-56">
          <ContextMenuItem onClick={() => patch({ snoozed: !conversation.snoozed })}>
            <Clock className="size-4" strokeWidth={1.75} />
            {ui.chat.convMenuViewLater}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => patch({ pinned: !conversation.pinned })}>
            {conversation.pinned ? (
              <PinOff className="size-4" strokeWidth={1.75} />
            ) : (
              <Pin className="size-4" strokeWidth={1.75} />
            )}
            {conversation.pinned ? ui.chat.convMenuUnpin : ui.chat.convMenuPin}
          </ContextMenuItem>
          <ContextMenuItem onClick={() => patch({ muted: !conversation.muted })}>
            {conversation.muted ? (
              <BellRing className="size-4" strokeWidth={1.75} />
            ) : (
              <BellOff className="size-4" strokeWidth={1.75} />
            )}
            {conversation.muted ? ui.chat.convMenuUnmute : ui.chat.convMenuMute}
          </ContextMenuItem>
          <ContextMenuItem onClick={hide}>
            <EyeOff className="size-4" strokeWidth={1.75} />
            {ui.chat.convMenuHide}
          </ContextMenuItem>
          {canLeave ? (
            <ContextMenuItem variant="destructive" onClick={() => setLeaveOpen(true)}>
              <LogOut className="size-4" strokeWidth={1.75} />
              {leaveLabel}
            </ContextMenuItem>
          ) : null}
        </ContextMenuContent>
      </ContextMenu>
      {isTouchOrMobile ? (
        <AdaptiveSheet
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          title={ui.mobile.chat.conversationActions}
        >
          <div className="flex flex-col gap-1 px-3 py-3">
            <button
              type="button"
              onClick={() => {
                setSheetOpen(false);
                patch({ snoozed: !conversation.snoozed });
              }}
              className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground active:bg-accent"
            >
              <Clock className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
              <span>{ui.chat.convMenuViewLater}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setSheetOpen(false);
                patch({ pinned: !conversation.pinned });
              }}
              className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground active:bg-accent"
            >
              {conversation.pinned ? (
                <PinOff className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
              ) : (
                <Pin className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
              )}
              <span>{conversation.pinned ? ui.chat.convMenuUnpin : ui.chat.convMenuPin}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setSheetOpen(false);
                patch({ muted: !conversation.muted });
              }}
              className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground active:bg-accent"
            >
              {conversation.muted ? (
                <BellRing className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
              ) : (
                <BellOff className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
              )}
              <span>{conversation.muted ? ui.chat.convMenuUnmute : ui.chat.convMenuMute}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setSheetOpen(false);
                hide();
              }}
              className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-danger active:bg-accent"
            >
              <EyeOff className="size-5 shrink-0" strokeWidth={1.75} />
              <span>{ui.chat.convMenuHide}</span>
            </button>
            {canLeave ? (
              <button
                type="button"
                onClick={() => {
                  setSheetOpen(false);
                  setLeaveOpen(true);
                }}
                className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-danger active:bg-accent"
              >
                <LogOut className="size-5 shrink-0" strokeWidth={1.75} />
                <span>{leaveLabel}</span>
              </button>
            ) : null}
          </div>
        </AdaptiveSheet>
      ) : null}
      {canLeave && leaveOpen ? (
        <Suspense fallback={null}>
          <LeaveConversationDialog
            conversation={conversation}
            open={leaveOpen}
            onOpenChange={setLeaveOpen}
          />
        </Suspense>
      ) : null}
    </>
  );
}
