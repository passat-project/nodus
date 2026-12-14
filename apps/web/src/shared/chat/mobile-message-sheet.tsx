import { useState } from 'react';
import type { ChatMessage } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { shortPersonName } from '../lib/format.js';
import { useLongPress } from '../lib/use-long-press.js';
import { useIsTouchOrMobile } from '../lib/use-mobile.js';
import { AdaptiveSheet } from '../ui/adaptive-sheet.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import type { MenuItem } from './message-menu-items.js';
import { ReactionGlyph } from './reaction-glyph.js';
import { useReactionToggle } from './reaction-mutations.js';
import { REACTION_QUICK } from './reaction-presets.js';

/** Селектор кликабельной поверхности сообщения для контекстного меню и long-press. */
export const MESSAGE_SURFACE_SELECTOR =
  '[data-slot="bubble-content"], [data-slot="post-surface"], [data-slot="message-tombstone"], [data-slot="sticker-surface"], [data-slot="sticker-body"], [data-slot="sticker-glyph"], [data-slot="media-message"]';

export interface MobileMessageMenuState {
  enabled: boolean;
  open: boolean;
  setOpen: (open: boolean) => void;
  triggerProps: ReturnType<typeof useLongPress> | undefined;
}

/**
 * Хук мобильной шторки действий над сообщением: включает long-press только на
 * сенсорных/мобильных экранах и только по поверхности пузыря/поста (#1283).
 */
export function useMobileMessageMenu(onBeforeOpen: () => void): MobileMessageMenuState {
  const enabled = useIsTouchOrMobile();
  const [open, setOpen] = useState(false);
  const longPressHandlers = useLongPress(
    () => {
      onBeforeOpen();
      setOpen(true);
    },
    {
      enabled,
      canStart: (target) =>
        Boolean(target instanceof HTMLElement && target.closest(MESSAGE_SURFACE_SELECTOR)),
    },
  );
  return { enabled, open, setOpen, triggerProps: enabled ? longPressHandlers : undefined };
}

/** Обёртка рендера мобильной шторки, инкапсулирующая проверку `menu.enabled`. */
export function MobileMessageMenuPortal({
  menu,
  message,
  selection,
  onRun,
}: {
  menu: MobileMessageMenuState;
  message: ChatMessage;
  selection: { items: readonly MenuItem[]; showViewers: boolean };
  onRun: (item: MenuItem, close: () => void) => void;
}) {
  if (!menu.enabled) return null;
  return (
    <MobileMessageSheet
      open={menu.open}
      onOpenChange={menu.setOpen}
      message={message}
      items={selection.items}
      showViewers={selection.showViewers}
      onRunItem={(item) => onRun(item, () => menu.setOpen(false))}
    />
  );
}

export interface MobileMessageSheetProps {
  /** Открыта ли шторка действий сообщения. */
  open: boolean;
  /** Изменение состояния открытия шторки. */
  onOpenChange: (open: boolean) => void;
  /** Целевое сообщение (для быстрых реакций и списка просмотревших). */
  message: ChatMessage;
  /** Доступные пункты действий из единого реестра `buildMessageItems`. */
  items: readonly MenuItem[];
  /** Показывать ли секцию «Кто просмотрел». */
  showViewers: boolean;
  /** Исполнитель пункта меню (единый с ПКМ-меню). */
  onRunItem: (item: MenuItem) => void;
}

/**
 * Мобильная шторка действий над сообщением (аналог Telegram Mobile, #1283):
 * открывается по долгому нажатию на пузырь сообщения на сенсорном экране.
 * - Верхний ряд: быстрые реакции в 1 тап (`REACTION_QUICK`).
 * - Список всех доступных действий (Ответить, Копировать, Переслать, Закрепить,
 *   В избранное, Создать задачу, Выбрать, Редактировать, Удалить) со строками ≥ 48px.
 */
export function MobileMessageSheet({
  open,
  onOpenChange,
  message,
  items,
  showViewers,
  onRunItem,
}: MobileMessageSheetProps) {
  const toggleReaction = useReactionToggle(message.conversationId);
  const myReactions = new Set((message.reactions ?? []).filter((r) => r.mine).map((r) => r.emoji));
  const canReact = message.seq > 0 && !message.deletedAt;

  return (
    <AdaptiveSheet
      open={open}
      onOpenChange={onOpenChange}
      title={ui.mobile.chat.messageActions}
      srOnlyTitle
    >
      <div className="flex flex-col gap-2 px-3 pt-1 pb-2">
        {/* Полоса быстрых реакций (в 1 тап, как в Telegram) */}
        {canReact ? (
          <div
            data-no-scrollbar
            className="flex items-center justify-between gap-1 overflow-x-auto rounded-2xl border border-border bg-muted/40 px-2 py-1.5"
          >
            {REACTION_QUICK.map((emoji) => {
              const active = myReactions.has(emoji);
              return (
                <button
                  key={emoji}
                  type="button"
                  aria-label={emoji}
                  aria-pressed={active}
                  onClick={() => {
                    toggleReaction.mutate({
                      messageId: message.id,
                      emoji,
                      remove: active,
                    });
                    onOpenChange(false);
                  }}
                  className={cn(
                    'flex size-11 shrink-0 items-center justify-center rounded-xl transition-colors active:scale-95',
                    active ? 'bg-primary/15 ring-1 ring-primary/40' : 'hover:bg-accent',
                  )}
                >
                  <ReactionGlyph emoji={emoji} className="size-6 text-xl" />
                </button>
              );
            })}
          </div>
        ) : null}

        {/* Список команд сообщения */}
        <div className="overflow-hidden rounded-2xl border border-border bg-card">
          {items.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              disabled={item.disabled}
              onClick={() => {
                onOpenChange(false);
                onRunItem(item);
              }}
              className={cn(
                'flex min-h-12 w-full items-center gap-3 px-4 py-2.5 text-left text-sm font-medium transition-colors active:bg-accent disabled:opacity-40',
                idx > 0 && 'border-t border-border',
                item.danger ? 'text-danger' : 'text-foreground',
              )}
            >
              <item.icon className="size-4 shrink-0" strokeWidth={1.75} />
              <span className="min-w-0 flex-1">{item.label}</span>
            </button>
          ))}
        </div>

        {/* Кто просмотрел (компактная сводка внизу шторки, без вложенного hover-подменю) */}
        {showViewers && message.readBy && message.readBy.length > 0 ? (
          <div className="rounded-2xl border border-border bg-muted/30 px-3.5 py-2.5">
            <p className="mb-2 text-xs font-medium text-muted-foreground">
              {ui.chat.whoViewed} ({message.readBy.length})
            </p>
            <div className="flex max-h-36 flex-col gap-1.5 overflow-y-auto">
              {message.readBy.map((viewer) => (
                <div key={viewer.id} className="flex items-center gap-2.5">
                  <PersonAvatar
                    name={viewer.displayName}
                    avatarUrl={viewer.avatarUrl}
                    decorative
                    className="size-6 shrink-0"
                  />
                  <span className="min-w-0 flex-1 truncate text-xs text-foreground">
                    {shortPersonName(viewer.displayName)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </AdaptiveSheet>
  );
}
