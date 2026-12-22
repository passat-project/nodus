import type { RefObject } from 'react';
import type { ChatMessage } from '@nodus/contracts';
import { MessageScrollerItem } from '@nodus/ui/components/message-scroller';

import type { ChatAlign } from './chat-prefs.js';
import { ChatMessageItem } from './chat-message.js';
import { DayChip } from './day-chip.js';
import type { FeedBlock } from './feed-window-types.js';
import { MessageAuthorAvatar } from './message-avatar.js';
import { formatDayLabel, startsNewDay, type MessageRun } from './message-groups.js';
import { stableMessageKey } from './message-key.js';
import { MessageMenu } from './message-menu.js';
import { MessageRow } from './message-row.js';
import { splitRun } from './message-run-parts.js';
import { MessageRunView } from './message-run.js';

/** Живые колбэки выделения, читаемые на момент вызова, чтобы блоки не
 *  пересобирались при каждом рендере. */
export interface ThreadSelectionLive {
  toggle: (key: string, shift: boolean) => void;
  getSelectedMessages: () => ChatMessage[];
}

export interface BuildThreadBlocksParams {
  /** Корневой пост треда (может ещё не загрузиться). */
  root: ChatMessage | undefined;
  /** Принадлежит ли корневой пост текущему пользователю. */
  rootMine: boolean;
  /** Серии ответов треда. */
  runs: readonly MessageRun[];
  /** Выравнивание ленты (одна сторона / обе стороны). */
  align: ChatAlign;
  conversationId: string;
  scope: string;
  selectionActive: boolean;
  selectedSet: ReadonlySet<string>;
  live: RefObject<ThreadSelectionLive>;
  /** Выше есть недогруженные ответы треда. */
  hasMore?: boolean;
  /** Право закреплять/откреплять сообщения в канале/треде. */
  canPin?: boolean;
}

/**
 * Собирает блоки окна ленты треда (#1134): корневой пост (первый блок со
 * штриховым разделителем и полным набором слотов), чипы дней и части серий
 * ответов одного автора (`omitAvatar` + `series` для единого `subgrid`-аватара).
 */
export function buildThreadBlocks({
  root,
  rootMine,
  runs,
  align,
  conversationId,
  scope,
  selectionActive,
  selectedSet,
  live,
  hasMore = false,
  canPin,
}: BuildThreadBlocksParams): FeedBlock[] {
  const list: FeedBlock[] = [];
  if (root) {
    list.push({
      key: `root:${stableMessageKey(root)}`,
      day: formatDayLabel(root.createdAt),
      messageIds: [root.id],
      remapKeys: [stableMessageKey(root)],
      spacingBefore: 'series',
      node: (
        <MessageScrollerItem messageId={root.id}>
          <MessageRow
            messageId={root.id}
            selectionKey={root.clientMessageId}
            selectable={selectionActive && !root.deletedAt}
            selected={selectedSet.has(root.clientMessageId)}
            onToggle={(shift) => live.current.toggle(root.clientMessageId, shift)}
          >
            {root.deletedAt ? (
              <ChatMessageItem message={root} mine={rootMine} showName={!rootMine} />
            ) : (
              <MessageMenu
                message={root}
                mine={rootMine}
                conversationId={conversationId}
                scope={scope}
                canPin={canPin}
                messagesOfSelection={() => live.current.getSelectedMessages()}
                /* #968: окно обсуждения — язычок «Ответить» нужен и у корня
                   треда: цитата поста в ответе — ответ конкретному человеку,
                   а не второй вход в обсуждение (тот — в ленте канала). */
                inThread
              >
                <ChatMessageItem
                  message={root}
                  mine={rootMine}
                  showName={!rootMine}
                  reactionsHidden={selectionActive}
                />
              </MessageMenu>
            )}
          </MessageRow>
          <span aria-hidden className="mt-3 block border-b border-dashed border-border" />
        </MessageScrollerItem>
      ),
    });
  }
  runs.forEach((run, runIndex) => {
    const prevLast = runIndex === 0 ? root : runs[runIndex - 1]?.last;
    const { first } = run;
    const firstKey = stableMessageKey(first);
    const dayLabel = formatDayLabel(first.createdAt);
    const newDay = runIndex === 0 && !root && hasMore ? false : startsNewDay(prevLast, first);
    const atEnd = run.mine && align === 'both';
    const series = {
      key: firstKey,
      atEnd,
      renderAvatar: () => <MessageAuthorAvatar author={run.last.author} mine={run.mine} />,
    };
    if (newDay) {
      list.push({
        key: `day:${firstKey}`,
        spacingBefore: 'series',
        node: (
          <MessageScrollerItem>
            <DayChip label={dayLabel} />
          </MessageScrollerItem>
        ),
      });
    }
    splitRun(run).forEach((part, partIndex) =>
      list.push({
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
            renderItem={(message, attrs) => (
              <MessageScrollerItem messageId={message.id} style={attrs.style}>
                <MessageRow
                  messageId={message.id}
                  selectionKey={message.clientMessageId}
                  enterKey={stableMessageKey(message)}
                  selectable={selectionActive && !message.deletedAt}
                  selected={selectedSet.has(message.clientMessageId)}
                  onToggle={(shift) => live.current.toggle(message.clientMessageId, shift)}
                >
                  {message.deletedAt ? (
                    <ChatMessageItem
                      message={message}
                      mine={run.mine}
                      showName={attrs.showName}
                      avatarSlot="none"
                      tail={attrs.tail}
                    />
                  ) : (
                    <MessageMenu
                      message={message}
                      mine={run.mine}
                      conversationId={conversationId}
                      scope={scope}
                      canPin={canPin}
                      messagesOfSelection={live.current.getSelectedMessages}
                      /* #968: ответы треда — цитата соседнего
                         сообщения тем же композером треда. */
                      inThread
                    >
                      <ChatMessageItem
                        message={message}
                        mine={run.mine}
                        showName={attrs.showName}
                        avatarSlot="none"
                        tail={attrs.tail}
                        reactionsHidden={selectionActive}
                      />
                    </MessageMenu>
                  )}
                </MessageRow>
              </MessageScrollerItem>
            )}
          />
        ),
      }),
    );
  });
  return list;
}
