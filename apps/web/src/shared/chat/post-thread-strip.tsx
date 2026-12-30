import { ArrowLeft, ArrowRight } from 'lucide-react';
import type { ChatMessage } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { formatTime, plural } from '../lib/format.js';
import { PersonAvatar } from '../ui/person-avatar.js';
import { messageSurface } from './message-surface.js';
import { UnreadReactionBadge } from './unread-reaction-badge.js';

/** «N ответов» — полоса поста (ед./мн. по правилам ru). */
export function repliesLabel(count: number): string {
  return `${count} ${plural(count, [ui.chat.repliesOne, ui.chat.repliesFew, ui.chat.repliesMany])}`;
}

/** «+N новых» — счётчик непрочитанных ответов в общей полосе `ThreadStrip` (#1761). */
export function newRepliesLabel(count: number): string {
  return `+${count} ${plural(count, [ui.chat.newRepliesOne, ui.chat.newRepliesFew, ui.chat.newRepliesMany])}`;
}

/**
 * Нижняя полоса обсуждения поста канала и карточки общей «Ленты» проекта (#1761):
 * участники треда, счётчик ответов, точное число непрочитанных `+N новых` (либо
 * фолбэк-точка при одном булевом `threadUnread`) и время последнего ответа.
 * Вынесено из post-card (I5): потребляют живой пост, надгробие и карточка Ленты.
 */
export function ThreadStrip({
  surface,
  participants,
  repliesCount,
  lastReplyAt,
  threadUnread,
  unreadCount,
  unreadReactionsCount = 0,
}: {
  surface: ReturnType<typeof messageSurface>;
  participants: ChatMessage['author'][];
  repliesCount: number;
  lastReplyAt: string | null;
  threadUnread: boolean;
  /** Точное число непрочитанных сообщений (включая `quiet` у muted-наблюдателей Ленты). */
  unreadCount?: number;
  /** Число непросмотренных реакций на мои сообщения внутри этого треда (#1845). */
  unreadReactionsCount?: number;
}) {
  const showCount = typeof unreadCount === 'number' && unreadCount > 0;
  const hasUnreadReactions = unreadReactionsCount > 0;
  return (
    <>
      {participants.length > 0 ? (
        <span className="flex shrink-0 -space-x-1.5">
          {participants.slice(0, 3).map((p) => (
            <PersonAvatar
              key={p.id}
              name={p.displayName}
              avatarUrl={p.avatarUrl}
              decorative
              className={cn('size-5 ring-2', surface.ring)}
            />
          ))}
        </span>
      ) : null}
      {/* Счётчик — ТОЛЬКО при ответах (баг-вердикт 30.09: «0 ответов» в пустой
          полосе — мусор; при непрочитанном корневом посте Ленты без ответов
          показываем пилюлю `+N новых` без подписи «0 ответов», #1761). */}
      {repliesCount > 0 || showCount || hasUnreadReactions ? (
        <span
          className={cn(
            'flex min-w-0 items-center gap-1.5 font-mono text-label-sm tabular-nums',
            // Тон счётчика — тон поверхности (AA на любой заливке, валидатор #127).
            surface.stripText,
          )}
        >
          {repliesCount > 0 && !showCount && threadUnread ? (
            <span
              aria-label={ui.chat.threadUnreadHint}
              className={cn('size-1.5 shrink-0 rounded-full', surface.accentBg)}
            />
          ) : null}
          {repliesCount > 0 ? (
            <span className="truncate">
              {repliesLabel(repliesCount)}
              {lastReplyAt ? ` · ${formatTime(lastReplyAt)}` : ''}
            </span>
          ) : null}
          {showCount ? (
            <span
              data-slot="thread-unread-count"
              aria-label={newRepliesLabel(unreadCount)}
              className={cn(
                'inline-flex h-[18px] shrink-0 items-center justify-center whitespace-nowrap rounded-full px-1.5 font-sans text-[11px] font-medium tabular-nums select-none',
                surface.onFilled
                  ? 'bg-bubble-out-foreground/15 text-bubble-out-foreground'
                  : 'bg-info/15 text-info',
              )}
            >
              {/* Внутренний блочный flex-item: по CSS Inline 3 text-box-trim не работает
                  на flex-контейнере — только на вложенном span (канон CountBadge, #1195). */}
              <span className="optical-center">{newRepliesLabel(unreadCount)}</span>
            </span>
          ) : null}
          <UnreadReactionBadge
            variant="thread"
            count={unreadReactionsCount}
            onFilled={surface.onFilled}
          />
        </span>
      ) : null}
    </>
  );
}

/** Правый конец полосы — ЧЕСТНЫЙ тумблер треда (#1061): открыт — «Свернуть ←»
 *  (клик вернёт к ленте), закрыт — «Обсудить →» (тон поверхности, #127). */
export function ThreadStripEnter({
  surface,
  open,
}: {
  surface: ReturnType<typeof messageSurface>;
  open: boolean;
}) {
  return (
    <span
      className={cn('ml-auto inline-flex items-center gap-1 text-xs font-medium', surface.linkText)}
    >
      {open ? ui.chat.collapseThread : ui.chat.toThread}
      {open ? (
        <ArrowLeft className="size-3" strokeWidth={1.75} />
      ) : (
        <ArrowRight className="size-3" strokeWidth={1.75} />
      )}
    </span>
  );
}
