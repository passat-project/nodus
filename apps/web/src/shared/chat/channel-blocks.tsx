import { useMemo, useRef } from 'react';
import type { ChatMessage } from '@nodus/contracts';
import { MessageScrollerItem } from '@nodus/ui/components/message-scroller';

import type { useThreadStates } from './chat-queries.js';
import type { ChatAlign } from './chat-prefs.js';
import { DayChip } from './day-chip.js';
import { FeedPostRow } from './feed-post-row.js';
import { MessageAuthorAvatar } from './message-avatar.js';
import { formatDayLabel, startsNewDay } from './message-groups.js';
import type { MessageRun } from './message-groups.js';
import { stableMessageKey } from './message-key.js';
import { splitRun } from './message-run-parts.js';
import { MessageRunView } from './message-run.js';
import { SystemMessageRow } from './system-message-row.js';
import type { FeedBlock } from './use-feed-window.js';
import type { useFeedSelection } from './use-feed-selection.js';

/**
 * Блоки окна ленты канала (#1134): серия постов одного автора с её дата-чипом —
 * блоки `use-feed-window` (ключ — первый пост серии либо её части). Длинная
 * серия рвётся на части (message-run-parts.ts): иначе лента, где пишет один
 * автор, — один блок на всю историю. Содержимое блока — то же, что лента
 * рендерила напрямую.
 *
 * Колбэки и селект — через реф: блоки стабильны между рендерами, строки не
 * перемонтируются, а замыкания не стареют.
 */
export function useChannelBlocks({
  runs,
  align,
  repliesByRoot,
  threadStates,
  selection,
  conversationId,
  scope,
  openThreadId,
  onOpenThread,
  onCloseThread,
  canPin,
  hasMore = false,
}: {
  runs: readonly MessageRun[];
  align: ChatAlign;
  /** Ответы треда по корню: полоса обсуждения — у каждого поста со своими. */
  repliesByRoot: ReadonlyMap<string, ChatMessage[]>;
  threadStates: ReturnType<typeof useThreadStates>['data'];
  selection: ReturnType<typeof useFeedSelection>;
  conversationId: string;
  scope: string;
  openThreadId: string | null;
  onOpenThread: (rootId: string) => void;
  onCloseThread: () => void;
  /** Право закреплять/откреплять посты в ленте канала (#1711). */
  canPin?: boolean;
  /** Выше есть недогруженные посты: граница пакета ≠ начало дня. */
  hasMore?: boolean;
}): FeedBlock[] {
  const live = useRef({ onOpenThread, onCloseThread, selection });
  live.current = { onOpenThread, onCloseThread, selection };
  const selectionActive = selection.selectionActive;
  const selectedSet = selection.selectedSet;

  return useMemo(
    () =>
      runs.flatMap((run, runIndex) => {
        const prevRun = runIndex === 0 ? undefined : runs[runIndex - 1];
        const firstKey = stableMessageKey(run.first);
        const dayLabel = formatDayLabel(run.first.createdAt);
        const newDay = runIndex === 0 ? !hasMore : startsNewDay(prevRun?.last, run.first);
        const out: FeedBlock[] = [];
        // Дата-чип при смене дня — отдельным блоком НАД серией; первый чип
        // ленты без `pt-3`, чтобы совпадать по высоте с `top-2` плавающей даты.
        if (newDay) {
          out.push({
            key: `day:${firstKey}`,
            spacingBefore: runIndex === 0 ? undefined : 'series',
            node: (
              <MessageScrollerItem>
                <DayChip label={dayLabel} />
              </MessageScrollerItem>
            ),
          });
        }
        // Системные строки канала («Изменил название канала», «Обновил фото»)
        // рисуются во всю ширину ленты без колонки аватара (#733).
        if (run.first.kind === 'system') {
          out.push({
            key: firstKey,
            day: dayLabel,
            messageIds: run.items.map((message) => message.id),
            remapKeys: run.items.map(stableMessageKey),
            spacingBefore: newDay ? undefined : 'series',
            node: (
              <div className="flex min-w-0 flex-col gap-0.5">
                {run.items.map((message) => (
                  <MessageScrollerItem key={stableMessageKey(message)} messageId={message.id}>
                    <SystemMessageRow message={message} />
                  </MessageScrollerItem>
                ))}
              </div>
            ),
          });
          return out;
        }
        // «По обе стороны» (#151): своя серия прижимается вправо,
        // аватар зеркалится справа (MessageRunView), карточки — у
        // правого края; ширина карточки (max-w-2xl) сохраняется.
        const atEnd = run.mine && align === 'both';
        const series = {
          key: firstKey,
          atEnd,
          renderAvatar: () => <MessageAuthorAvatar author={run.last.author} mine={run.mine} />,
        };
        for (const [partIndex, part] of splitRun(run).entries()) {
          out.push({
            key: stableMessageKey(part.first),
            day: dayLabel,
            messageIds: part.items.map((message) => message.id),
            remapKeys: part.items.map(stableMessageKey),
            spacingBefore: partIndex === 0 ? 'series' : 'feed-run',
            series,
            node: (
              /* Посты — СЕРИЯМИ одного автора/дня (вердикт владельца
                 30.09, #164: как в чатах — один аватар на серию,
                 липкий; имя — у первого ЧУЖОГО поста серии: свои БЕЗ
                 имени, как в чатах (репорт владельца 01.10 #180);
                 ритм серии — «постовый» 6px, #175). Полоса обсуждения —
                 у КАЖДОГО поста со СВОИМИ данными (ответы/счётчик —
                 per-message, а не по первому посту серии: баг-вердикт
                 30.09 — ответ на второй пост серии показывал счётчик
                 первого). */
              <MessageRunView
                run={part}
                part={part}
                align={align}
                omitAvatar
                showName={false}
                spacing="feed"
                renderItem={(message, attrs) => (
                  <FeedPostRow
                    message={message}
                    mine={run.mine}
                    atEnd={atEnd}
                    showName={part.head && message.id === part.first.id && !run.mine}
                    replies={repliesByRoot.get(message.id) ?? []}
                    threadUnread={Boolean(threadStates?.get(message.id)?.unreadCount)}
                    threadUnreadCount={threadStates?.get(message.id)?.unreadCount ?? 0}
                    threadUnreadReactionsCount={
                      threadStates?.get(message.id)?.unreadReactionsCount ?? 0
                    }
                    selectionActive={selectionActive}
                    selected={selectedSet.has(message.clientMessageId)}
                    onToggle={(shift) =>
                      live.current.selection.toggle(message.clientMessageId, shift)
                    }
                    conversationId={conversationId}
                    scope={scope}
                    onOpenThread={(rootId) => live.current.onOpenThread(rootId)}
                    onCloseThread={() => live.current.onCloseThread()}
                    openThreadId={openThreadId}
                    getSelectedMessages={() => live.current.selection.getSelectedMessages()}
                    canPin={canPin}
                    style={attrs.style}
                  />
                )}
              />
            ),
          });
        }
        return out;
      }),
    [
      align,
      canPin,
      conversationId,
      hasMore,
      openThreadId,
      repliesByRoot,
      runs,
      scope,
      selectedSet,
      selectionActive,
      threadStates,
    ],
  );
}
