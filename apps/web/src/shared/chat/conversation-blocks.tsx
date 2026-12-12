import { useMemo, useRef, type CSSProperties } from 'react';
import { ui } from '@nodus/contracts';
import { MessageScrollerItem } from '@nodus/ui/components/message-scroller';

import { ChatMessageItem } from './chat-message.js';
import { useChatAlignment } from './chat-layout.js';
import { DayChip } from './day-chip.js';
import { MessageAuthorAvatar } from './message-avatar.js';
import { formatDayLabel, startsNewDay } from './message-groups.js';
import type { MessageRun } from './message-groups.js';
import { MessageMenu } from './message-menu.js';
import { MessageRow } from './message-row.js';
import { splitRun } from './message-run-parts.js';
import { MessageRunView } from './message-run.js';
import { SystemLogCollapseRow, type FeedRunSegment } from './system-log-collapse.js';
import type { FeedBlock } from './use-feed-window.js';
import type { useFeedSelection } from './use-feed-selection.js';

/**
 * Блоки окна ленты беседы (#1134): дата-чип (отдельным блоком) и части серий
 * одного автора — блоки `use-feed-window` (ключ — первое сообщение части).
 * Подряд идущие части одной серии объединяются в `FeedWindowBlocks` в общий
 * CSS Grid (`subgrid`) с единым нативным липким аватаром — без швов и без JS.
 *
 * Селект — в зависимостях (строки перерисовываются с выделением); колбэки
 * селекта читаются из рефа на момент вызова — замыкание не стареет, пока
 * набор выделенного не изменился.
 */
export function useConversationBlocks({
  runs,
  segments: segmentsProp,
  onToggleSystemPack,
  showAuthor,
  firstUnreadId,
  selection,
  conversationId,
  scope,
  hasMore = false,
}: {
  runs: readonly MessageRun[];
  /** Сегменты с учётом свёрнутых пачек системных логов; если не переданы —
   *  используется плоский список `runs`. */
  segments?: readonly FeedRunSegment[];
  onToggleSystemPack?: (packId: string) => void;
  showAuthor: boolean;
  firstUnreadId: string | null;
  selection: ReturnType<typeof useFeedSelection>;
  conversationId: string;
  scope: string;
  /** Выше есть недогруженные сообщения: граница пакета ≠ начало дня. */
  hasMore?: boolean;
}): FeedBlock[] {
  const align = useChatAlignment();
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const selectedSet = selection.selectedSet;
  const selectionActive = selection.selectionActive;

  const segments = useMemo<readonly FeedRunSegment[]>(
    () => segmentsProp ?? runs.map((run) => ({ kind: 'run' as const, run })),
    [runs, segmentsProp],
  );

  return useMemo(
    () =>
      segments.flatMap((seg, segIndex) => {
        const prevSeg = segIndex === 0 ? undefined : segments[segIndex - 1];
        const prevLast = prevSeg
          ? prevSeg.kind === 'system_pack'
            ? prevSeg.last
            : prevSeg.run.last
          : undefined;
        const first = seg.kind === 'system_pack' ? seg.first : seg.run.first;
        const dayLabel = formatDayLabel(first.createdAt);
        // Пока выше есть недогруженная история (`hasMore`), верхний срез кэша
        // не является началом дня: инлайн DayChip на нём мелькал бы за плавающей
        // датой на каждой догрузке пакета.
        const newDay = segIndex === 0 ? !hasMore : startsNewDay(prevLast, first);
        const out: FeedBlock[] = [];
        // Дата-чип живёт отдельным блоком НАД серией: sticky-аватар серии не
        // заезжает на чип, а плавающая дата (day-bubble) не дублирует видимый чип.
        // Первый чип ленты идёт без `pt-3`, чтобы на `scrollTop = 0` встать
        // точно на линию `top-2` плавающей даты (как в Telegram, без скачка).
        if (newDay) {
          out.push({
            key: `day:${first.id}`,
            spacingBefore: segIndex === 0 ? undefined : 'series',
            node: (
              <MessageScrollerItem>
                <DayChip label={dayLabel} />
              </MessageScrollerItem>
            ),
          });
        }
        if (seg.kind === 'system_pack') {
          const renderRunItem = (
            run: MessageRun,
            message: MessageRun['items'][number],
            attrs: { showName: boolean; tail: boolean; style: CSSProperties },
          ) => (
            <MessageScrollerItem messageId={message.id} style={attrs.style}>
              <MessageRow
                messageId={message.id}
                selectionKey={message.clientMessageId}
                selectable={selectionActive && !message.deletedAt}
                selected={selectedSet.has(message.clientMessageId)}
                onToggle={(shift) => selectionRef.current.toggle(message.clientMessageId, shift)}
              >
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
              </MessageRow>
            </MessageScrollerItem>
          );

          out.push({
            key: `syspack:${seg.packId}`,
            day: dayLabel,
            messageIds: seg.collapsed
              ? undefined
              : seg.runs.flatMap((r) => r.items.map((m) => m.id)),
            spacingBefore: newDay ? undefined : 'series',
            node: seg.collapsed ? (
              <MessageScrollerItem>
                <SystemLogCollapseRow
                  count={seg.count}
                  authors={seg.authors}
                  collapsed
                  onToggle={() => onToggleSystemPack?.(seg.packId)}
                />
              </MessageScrollerItem>
            ) : (
              <div className="flex min-w-0 flex-col gap-0.5">
                {seg.runs.map((packRun) => (
                  <MessageRunView
                    key={packRun.first.id}
                    run={packRun}
                    align={align}
                    showName={showAuthor && !packRun.mine}
                    dividerBeforeId={firstUnreadId}
                    renderItem={(message, attrs) => renderRunItem(packRun, message, attrs)}
                  />
                ))}
                {seg.showCollapseButton ? (
                  <MessageScrollerItem>
                    <SystemLogCollapseRow
                      count={seg.count}
                      authors={seg.authors}
                      collapsed={false}
                      onToggle={() => onToggleSystemPack?.(seg.packId)}
                    />
                  </MessageScrollerItem>
                ) : null}
              </div>
            ),
          });
          return out;
        }

        const { run } = seg;
        const atEnd = run.mine && align === 'both';
        const series = {
          key: first.id,
          atEnd,
          renderAvatar: () => <MessageAuthorAvatar author={run.last.author} mine={run.mine} />,
        };
        for (const [partIndex, part] of splitRun(run).entries()) {
          out.push({
            key: part.first.id,
            day: dayLabel,
            messageIds: part.items.map((message) => message.id),
            spacingBefore: partIndex === 0 ? 'series' : 'chat-run',
            series,
            node: (
              <MessageRunView
                run={part}
                part={part}
                align={align}
                omitAvatar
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
            ),
          });
        }
        return out;
      }),
    [
      align,
      conversationId,
      firstUnreadId,
      hasMore,
      onToggleSystemPack,
      scope,
      segments,
      selectedSet,
      selectionActive,
      showAuthor,
    ],
  );
}
