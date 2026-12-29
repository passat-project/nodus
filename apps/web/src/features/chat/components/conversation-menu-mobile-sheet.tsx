import { BellOff, BellRing, Clock, EyeOff, LogOut, Moon, Pin, PinOff, VolumeX } from 'lucide-react';
import { ui, type ConversationListItem } from '@nodus/contracts';

import { AdaptiveSheet } from '../../../shared/ui/adaptive-sheet.js';

/**
 * Мобильная шторка действий над беседой (открывается по long-press на сенсорных экранах, #1283, #2021):
 * повторяет полный набор действий контекстного меню, включая все режимы тишины
 * («Без звука», «На 1 час», «До завтра», «Выключить уведомления», «Включить уведомления»).
 */
export function ConversationMenuMobileSheet({
  open,
  onOpenChange,
  conversation,
  hasAnySilence,
  canLeave,
  leaveLabel,
  onToggleSnooze,
  onTogglePin,
  onUnmuteAll,
  onToggleSoundOnly,
  onMute1h,
  onMuteTomorrow,
  onMuteForever,
  onHide,
  onOpenLeave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversation: ConversationListItem;
  hasAnySilence: boolean;
  canLeave: boolean;
  leaveLabel: string;
  onToggleSnooze: () => void;
  onTogglePin: () => void;
  onUnmuteAll: () => void;
  onToggleSoundOnly: () => void;
  onMute1h: () => void;
  onMuteTomorrow: () => void;
  onMuteForever: () => void;
  onHide: () => void;
  onOpenLeave: () => void;
}) {
  function run(action: () => void) {
    onOpenChange(false);
    action();
  }

  return (
    <AdaptiveSheet
      open={open}
      onOpenChange={onOpenChange}
      title={ui.mobile.chat.conversationActions}
    >
      <div className="flex flex-col gap-1 px-3 py-3">
        {conversation.snoozed || conversation.unreadCount === 0 ? (
          <button
            type="button"
            onClick={() => run(onToggleSnooze)}
            className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground active:bg-accent"
          >
            <Clock className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
            <span>
              {conversation.snoozed ? ui.chat.convMenuUnsnooze : ui.chat.convMenuViewLater}
            </span>
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => run(onTogglePin)}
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
            onClick={() => run(onUnmuteAll)}
            className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground active:bg-accent"
          >
            <BellRing className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
            <span>{ui.chat.convMenuUnmuteAll}</span>
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={() => run(onToggleSoundOnly)}
              className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground active:bg-accent"
            >
              <VolumeX className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
              <span>{ui.chat.convMenuMuteSoundOnly}</span>
            </button>
            <button
              type="button"
              onClick={() => run(onMute1h)}
              className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground active:bg-accent"
            >
              <Clock className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
              <span>{ui.chat.convMenuMute1h}</span>
            </button>
            <button
              type="button"
              onClick={() => run(onMuteTomorrow)}
              className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground active:bg-accent"
            >
              <Moon className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
              <span>{ui.chat.convMenuMuteTomorrow}</span>
            </button>
            <button
              type="button"
              onClick={() => run(onMuteForever)}
              className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-foreground active:bg-accent"
            >
              <BellOff className="size-5 shrink-0 text-muted-foreground" strokeWidth={1.75} />
              <span>{ui.chat.convMenuMuteForever}</span>
            </button>
          </>
        )}
        <button
          type="button"
          onClick={() => run(onHide)}
          className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-danger active:bg-accent"
        >
          <EyeOff className="size-5 shrink-0" strokeWidth={1.75} />
          <span>{ui.chat.convMenuHide}</span>
        </button>
        {canLeave ? (
          <button
            type="button"
            onClick={() => run(onOpenLeave)}
            className="flex min-h-12 w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-left text-sm font-medium text-danger active:bg-accent"
          >
            <LogOut className="size-5 shrink-0" strokeWidth={1.75} />
            <span>{leaveLabel}</span>
          </button>
        ) : null}
      </div>
    </AdaptiveSheet>
  );
}
