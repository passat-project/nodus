import type { MutableRefObject } from 'react';
import type { ChatMessage, FavoriteCard } from '@nodus/contracts';
import { MessageScrollerItem } from '@nodus/ui/components/message-scroller';

import { DayChip } from './day-chip.js';
import { MessageAuthorAvatar } from './message-avatar.js';
import { formatDayLabel, startsNewDay, type MessageRun } from './message-groups.js';
import { stableMessageKey } from './message-key.js';
import { splitRun } from './message-run-parts.js';
import { MessageRunView } from './message-run.js';
import { FavoriteRunMessage } from './notes-row.js';
import type { FeedBlock } from './use-feed-window.js';

/** Живые колбэки выделения витрины «Избранного» — передаются через ref, чтобы не пересобирать блоки. */
export type NotesSelectionLive = {
  toggle: (id: string, shift: boolean) => void;
  getSelectedMessages: () => ChatMessage[];
};

/** Параметры сборки оконных блоков ленты «Избранного» (#1134, #1525). */
export type BuildNotesBlocksParams = {
  runs: MessageRun[];
  hasMore: boolean;
  align: 'one' | 'both';
  conversationId: string;
  scope: string;
  feedCardIds: Set<string>;
  cardsById: Map<string, FavoriteCard>;
  optimisticLabels: Map<string, string[]>;
  selectionActive: boolean;
  selectedSet: Set<string>;
  liveSelectionRef: MutableRefObject<NotesSelectionLive>;
};

/**
 * Собирает плоский список блоков окна ленты «Избранного» (дата-чипы + части серий).
 * Ключи блоков и серий строятся по `stableMessageKey` (`author.id:clientMessageId`),
 * чтобы оптимистичная заметка не перемонтировалась при ответе сервера (#1525).
 */
export function buildNotesBlocks({
  runs,
  hasMore,
  align,
  conversationId,
  scope,
  feedCardIds,
  cardsById,
  optimisticLabels,
  selectionActive,
  selectedSet,
  liveSelectionRef,
}: BuildNotesBlocksParams): FeedBlock[] {
  return runs.flatMap((run, runIndex) => {
    const prevRun = runIndex === 0 ? undefined : runs[runIndex - 1];
    const firstKey = stableMessageKey(run.first);
    const dayLabel = formatDayLabel(run.first.createdAt);
    const newDay = runIndex === 0 ? !hasMore : startsNewDay(prevRun?.last, run.first);
    const atEnd = run.mine && align === 'both';
    const series = {
      key: firstKey,
      atEnd,
      renderAvatar: () => <MessageAuthorAvatar author={run.last.author} mine={run.mine} />,
    };
    const out: FeedBlock[] = [];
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
    for (const [partIndex, part] of splitRun(run).entries()) {
      out.push({
        key: stableMessageKey(part.first),
        day: dayLabel,
        messageIds: part.items.map((message) => message.id),
        remapKeys: part.items.map(stableMessageKey),
        spacingBefore: partIndex === 0 ? 'series' : 'chat-run',
        series,
        node: (
          <MessageRunView
            run={part}
            part={part}
            align={align}
            omitAvatar
            showName={!run.mine}
            renderItem={(message, attrs) => {
              // Тэг-цель строки: локальная оптимистичная метка первична (#215),
              // затем карточка, затем пустышка (апсерт).
              const opt = optimisticLabels.get(message.id);
              const card = (feedCardIds.has(message.id) ? cardsById.get(message.id) : null) ?? null;
              const labelTarget = opt
                ? { messageId: message.id, labels: opt }
                : (cardsById.get(message.id) ?? { messageId: message.id, labels: [] });
              return (
                <FavoriteRunMessage
                  message={message}
                  card={card}
                  labelTarget={labelTarget}
                  mine={run.mine}
                  showName={attrs.showName}
                  tail={attrs.tail}
                  style={attrs.style}
                  conversationId={conversationId}
                  scope={scope}
                  selectionActive={selectionActive}
                  selectedSet={selectedSet}
                  onToggle={(id, shift) => liveSelectionRef.current.toggle(id, shift)}
                  messagesOfSelection={() => liveSelectionRef.current.getSelectedMessages()}
                />
              );
            }}
          />
        ),
      });
    }
    return out;
  });
}
