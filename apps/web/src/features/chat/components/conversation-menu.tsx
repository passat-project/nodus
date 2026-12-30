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

import {
  canLeaveConversation,
  isConversationEffectivelyMuted,
  isConversationSoundOnly,
} from '../../../shared/chat/conversations.js';
import { useLongPress } from '../../../shared/lib/use-long-press.js';
import { useIsTouchOrMobile } from '../../../shared/lib/use-mobile.js';
import { useUpdateConversation } from '../api/chat-api.js';
import { ConversationMenuMobileSheet } from './conversation-menu-mobile-sheet.js';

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
  const isMuted = isConversationEffectivelyMuted(conversation);
  const isSoundOnly = isConversationSoundOnly(conversation);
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
          {conversation.snoozed || conversation.unreadCount === 0 ? (
            <ContextMenuItem onClick={() => patch({ snoozed: !conversation.snoozed })}>
              <Clock className="size-4" strokeWidth={1.75} />
              {conversation.snoozed ? ui.chat.convMenuUnsnooze : ui.chat.convMenuViewLater}
            </ContextMenuItem>
          ) : null}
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
        <ConversationMenuMobileSheet
          open={sheetOpen}
          onOpenChange={setSheetOpen}
          conversation={conversation}
          hasAnySilence={hasAnySilence}
          canLeave={canLeave}
          leaveLabel={leaveLabel}
          onToggleSnooze={() => patch({ snoozed: !conversation.snoozed })}
          onTogglePin={() => patch({ pinned: !conversation.pinned })}
          onUnmuteAll={unmuteAll}
          onToggleSoundOnly={toggleSoundOnly}
          onMute1h={muteForOneHour}
          onMuteTomorrow={muteUntilTomorrow}
          onMuteForever={muteForever}
          onHide={hide}
          onOpenLeave={() => setLeaveOpen(true)}
        />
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
