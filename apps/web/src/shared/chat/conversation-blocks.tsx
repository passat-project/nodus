import { useMemo, useRef } from 'react';
import { ui } from '@nodus/contracts';
import { MessageScrollerItem } from '@nodus/ui/components/message-scroller';

import { ChatMessageItem } from './chat-message.js';
import { DayChip } from './day-chip.js';
import { formatDayLabel, startsNewDay } from './message-groups.js';
import type { MessageRun } from './message-groups.js';
import { MessageMenu } from './message-menu.js';
import { MessageRow } from './message-row.js';
import { splitRun } from './message-run-parts.js';
import { MessageRunView } from './message-run.js';
import type { FeedBlock } from './use-feed-window.js';
import type { useFeedSelection } from './use-feed-selection.js';

/**
 * Блоки окна ленты беседы (#1134): серия сообщений одного автора с её
 * дата-чипом и разделителем непрочитанных — блоки `use-feed-window` (ключ —
 * первое сообщение серии либо её части). Длинная серия рвётся на части
 * (message-run-parts.ts): иначе лента, где пишет один автор, — один блок на
 * всю историю. Содержимое блока — то же, что лента рендерила напрямую:
 * обёртка блока лишь повторяет зазор колонки.
 *
 * Селект — в зависимостях (строки перерисовываются с выделением); колбэки
 * селекта читаются из рефа на момент вызова — замыкание не стареет, пока
 * набор выделенного не изменился.
 */
export function useConversationBlocks({
  runs,
  showAuthor,
  firstUnreadId,
  selection,
  conversationId,
  scope,
}: {
  runs: readonly MessageRun[];
  showAuthor: boolean;
  firstUnreadId: string | null;
  selection: ReturnType<typeof useFeedSelection>;
  conversationId: string;
  scope: string;
}): FeedBlock[] {
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const selectedSet = selection.selectedSet;
  const selectionActive = selection.selectionActive;

  return useMemo(
    () =>
      runs.flatMap((run, runIndex) => {
        const prevRun = runIndex === 0 ? undefined : runs[runIndex - 1];
        const { first } = run;
        const newDay = startsNewDay(prevRun?.last, first);
        return splitRun(run).map((part, partIndex) => ({
          key: part.first.id,
          day: formatDayLabel(first.createdAt),
          messageIds: part.items.map((message) => message.id),
          seriesKey: run.first.id,
          seriesPart: partIndex,
          spacingBefore: partIndex === 0 ? 'series' : 'chat-run',
          node: (
            <>
              {partIndex === 0 && newDay ? (
                <MessageScrollerItem>
                  <DayChip label={formatDayLabel(first.createdAt)} />
                </MessageScrollerItem>
              ) : null}
              <MessageRunView
                run={part}
                part={part}
                showName={showAuthor && !run.mine}
                dividerBeforeId={firstUnreadId}
                divider={
                  /* Разделитель непрочитанных — строго НАД первым
                     непрочитанным сообщением, даже ВНУТРИ серии
                     (спека раунда 4: якорь по REST-филлу одного
                     автора оставлял чип над всей серией, за
                     сгибом); my-[5px] держит ритм 12px (gap-3). */
                  <MessageScrollerItem>
                    <div className="my-[5px]">
                      <DayChip label={ui.chat.unreadDivider} kind="marker" />
                    </div>
                  </MessageScrollerItem>
                }
                renderItem={(message, attrs) => (
                  <MessageScrollerItem messageId={message.id} style={attrs.style}>
                    <MessageRow
                      messageId={message.id}
                      selectionKey={message.clientMessageId}
                      selectable={selectionActive && !message.deletedAt}
                      selected={selectedSet.has(message.clientMessageId)}
                      onToggle={(shift) =>
                        selectionRef.current.toggle(message.clientMessageId, shift)
                      }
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
                          messagesOfSelection={selectionRef.current.getSelectedMessages}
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
            </>
          ),
        }));
      }),
    [conversationId, firstUnreadId, runs, scope, selectedSet, selectionActive, showAuthor],
  );
}
