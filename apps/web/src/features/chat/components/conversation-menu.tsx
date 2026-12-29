import { lazy, Suspense, useState, type ReactNode } from 'react';
import {
  BellOff,
  BellRing,
  Clock,
  EyeOff,
  LogOut,
  Moon,
  Pin,
  PinOff,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { toast } from 'sonner';
import type { ConversationListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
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

/** Возвращает UTC ISO «завтра в 09:00» локального времени для пункта «Выключить до завтра». */
function tomorrowMorningIso(): string {
  const next = new Date();
  next.setDate(next.getDate() + 1);
  next.setHours(9, 0, 0, 0);
  return next.toISOString();
}

/**
 * Контекстное меню беседы (ПКМ по строке списка, #2021 — упрощённая модель Telegram):
 * «Посмотреть позже» / закрепить / подменю «Уведомления» (Без звука · На 1 час ·
 * До завтра · Выключить навсегда · Включить уведомления) / скрыть / выйти.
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
  const isMuted = conversation.muted;
  const isSoundOnly = !isMuted && conversation.muteMode === 'sound_only';
  const hasAnySilence = isMuted || isSoundOnly;

  const longPress = useLongPress(() => setSheetOpen(true), {
    enabled: isTouchOrMobile,
  });

  function patch(body: Parameters<typeof update.mutate>[0]['body']) {
    update.mutate({ id: conversation.id, body });
  }
  function unmuteAll() {
    patch({ muted: false, mutedUntil: null, muteMode: 'all' });
  }
  function muteForOneHour() {
    patch({ mutedUntil: new Date(Date.now() + 60 * 60_000).toISOString() });
  }
  function muteUntilTomorrow() {
    patch({ mutedUntil: tomorrowMorningIso() });
  }
  function muteForever() {
    patch({ muted: true });
  }
  function toggleSoundOnly() {
    if (isSoundOnly) {
      unmuteAll();
    } else {
      patch({ muteMode: 'sound_only' });
    }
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
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              {isMuted ? (
                <BellOff className="size-4" strokeWidth={1.75} />
              ) : isSoundOnly ? (
                <VolumeX className="size-4" strokeWidth={1.75} />
              ) : (
                <BellRing className="size-4" strokeWidth={1.75} />
              )}
              {ui.chat.convMenuNotifications}
            </ContextMenuSubTrigger>
            <ContextMenuSubContent sideOffset={2} className="w-56">
              {hasAnySilence ? (
                <>
                  <ContextMenuItem onClick={unmuteAll}>
                    <BellRing className="size-4" strokeWidth={1.75} />
                    {ui.chat.convMenuUnmuteAll}
                  </ContextMenuItem>
                  <ContextMenuSeparator />
                </>
              ) : null}
              <ContextMenuItem onClick={toggleSoundOnly}>
                {isSoundOnly ? (
                  <Volume2 className="size-4" strokeWidth={1.75} />
                ) : (
                  <VolumeX className="size-4" strokeWidth={1.75} />
                )}
                {isSoundOnly ? ui.chat.convMenuUnmuteSoundOnly : ui.chat.convMenuMuteSoundOnly}
              </ContextMenuItem>
              <ContextMenuItem onClick={muteForOneHour}>
                <Clock className="size-4" strokeWidth={1.75} />
                {ui.chat.convMenuMute1h}
              </ContextMenuItem>
              <ContextMenuItem onClick={muteUntilTomorrow}>
                <Moon className="size-4" strokeWidth={1.75} />
                {ui.chat.convMenuMuteTomorrow}
              </ContextMenuItem>
              {!isMuted || conversation.mutedUntil ? (
                <ContextMenuItem variant="destructive" onClick={muteForever}>
                  <BellOff className="size-4" strokeWidth={1.75} />
                  {ui.chat.convMenuMuteForever}
                </ContextMenuItem>
              ) : null}
            </ContextMenuSubContent>
          </ContextMenuSub>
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
            {hasAnySilence ? (
              <button
                type="button"
                onClick={() => {
                  setSheetOpen(false);
                  unmuteAll();
                }}
                className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground active:bg-accent"
              >
                <BellRing className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                <span>{ui.chat.convMenuUnmuteAll}</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setSheetOpen(false);
                    toggleSoundOnly();
                  }}
                  className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground active:bg-accent"
                >
                  <VolumeX className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                  <span>{ui.chat.convMenuMuteSoundOnly}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSheetOpen(false);
                    muteForOneHour();
                  }}
                  className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground active:bg-accent"
                >
                  <Clock className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                  <span>{ui.chat.convMenuMute1h}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSheetOpen(false);
                    muteForever();
                  }}
                  className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground active:bg-accent"
                >
                  <BellOff className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                  <span>{ui.chat.convMenuMuteForever}</span>
                </button>
              </>
            )}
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
