import { Fragment, useMemo, useRef } from 'react';
import { ui } from '@nodus/contracts';
import { MessageScrollerItem } from '@nodus/ui/components/message-scroller';

import { formatDayShort } from '../lib/format.js';
import { ChatMessageItem } from './chat-message.js';
import { useChatAlignment } from './chat-layout.js';
import { DayChip } from './day-chip.js';
import { MessageAuthorAvatar } from './message-avatar.js';
import { formatDayLabel, startsNewDay } from './message-groups.js';
import type { MessageRun } from './message-groups.js';
import { stableMessageKey } from './message-key.js';
import { MessageMenu } from './message-menu.js';
import { MessageRow } from './message-row.js';
import { splitRun } from './message-run-parts.js';
import { MessageRunView } from './message-run.js';
import {
  isSystemLogKind,
  SystemLogCollapseRow,
  type FeedRunSegment,
} from './system-log-collapse.js';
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
  canPin,
}: {
  runs?: readonly MessageRun[];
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
  /** Право закреплять/откреплять сообщения в текущей беседе (передаётся сверху без лишних подписок). */
  canPin?: boolean;
}): FeedBlock[] {
  const align = useChatAlignment();
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const selectedSet = selection.selectedSet;
  const selectionActive = selection.selectionActive;

  const segments = useMemo<readonly FeedRunSegment[]>(
    () => segmentsProp ?? (runs ?? []).map((run) => ({ kind: 'run' as const, run })),
    [runs, segmentsProp],
  );

  return useMemo(() => {
    // Разделитель непрочитанных — единый JSX для обычных серий и раскрытых пачек.
    const unreadDivider = (
      <MessageScrollerItem>
        <div className="my-[5px]">
          <DayChip label={ui.chat.unreadDivider} kind="marker" />
        </div>
      </MessageScrollerItem>
    );
    return segments.flatMap((seg, segIndex) => {
      const prevSeg = segIndex === 0 ? undefined : segments[segIndex - 1];
      // Внутри системной пачки дата-чипы не рисуются (даты показаны прямо в
      // строках многодневной пачки), поэтому для следующего сегмента всегда
      // сравниваем с `prevSeg.first` — чип следующего дня никогда не прыгает
      // при раскрытии и сворачивании пачки (#733).
      const prevLast = prevSeg
        ? prevSeg.kind === 'system_pack'
          ? prevSeg.first
          : prevSeg.run.last
        : undefined;
      const first = seg.kind === 'system_pack' ? seg.first : seg.run.first;
      const firstKey = stableMessageKey(first);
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
          key: `day:${firstKey}`,
          spacingBefore: segIndex === 0 ? undefined : 'series',
          node: (
            <MessageScrollerItem>
              <DayChip label={dayLabel} />
            </MessageScrollerItem>
          ),
        });
      }

      /** Рендер одной системной строки на всю ширину ленты (без колонки аватара). */
      const renderSystemRow = (
        run: MessageRun,
        message: MessageRun['items'][number],
        showDate: boolean,
      ) => (
        <Fragment key={stableMessageKey(message)}>
          {message.id === firstUnreadId ? unreadDivider : null}
          <MessageScrollerItem messageId={message.id}>
            <MessageRow
              messageId={message.id}
              selectionKey={message.clientMessageId}
              enterKey={stableMessageKey(message)}
              selectable={false}
              selected={false}
              onToggle={(shift) => selectionRef.current.toggle(message.clientMessageId, shift)}
            >
              <MessageMenu
                message={message}
                mine={run.mine}
                conversationId={conversationId}
                scope={scope}
                canPin={canPin}
                messagesOfSelection={selectionRef.current.getSelectedMessages}
              >
                <ChatMessageItem
                  message={message}
                  mine={run.mine}
                  showName={false}
                  avatarSlot="none"
                  tail={false}
                  reactionsHidden={selectionActive}
                  showDate={showDate}
                />
              </MessageMenu>
            </MessageRow>
          </MessageScrollerItem>
        </Fragment>
      );

      if (seg.kind === 'system_pack') {
        const dateRange = seg.spansMultipleDays
          ? `${formatDayShort(seg.first.createdAt)}–${formatDayShort(seg.last.createdAt)}`
          : undefined;
        out.push({
          key: `syspack:${seg.packId}`,
          day: dayLabel,
          messageIds: seg.collapsed ? undefined : seg.runs.flatMap((r) => r.items.map((m) => m.id)),
          spacingBefore: newDay ? undefined : 'series',
          node: seg.collapsed ? (
            <MessageScrollerItem messageId={seg.last.id}>
              <SystemLogCollapseRow
                count={seg.count}
                authors={seg.authors}
                dateRange={dateRange}
                collapsed
                onToggle={() => onToggleSystemPack?.(seg.packId)}
              />
            </MessageScrollerItem>
          ) : (
            <div className="flex min-w-0 flex-col gap-0.5">
              {seg.runs.flatMap((packRun) =>
                packRun.items.map((message) =>
                  renderSystemRow(packRun, message, seg.spansMultipleDays),
                ),
              )}
              {seg.showCollapseButton ? (
                <MessageScrollerItem>
                  <SystemLogCollapseRow
                    count={seg.count}
                    authors={seg.authors}
                    dateRange={dateRange}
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
      // Одиночные системные строки (или несклеенные из-за закрепа/границы непрочитанных)
      // рисуются во всю ширину ленты без колонки аватара, как и раскрытые пачки.
      if (isSystemLogKind(run.first) && !run.first.deletedAt) {
        out.push({
          key: firstKey,
          day: dayLabel,
          messageIds: run.items.map((message) => message.id),
          remapKeys: run.items.map(stableMessageKey),
          spacingBefore: newDay ? undefined : 'series',
          node: (
            <div className="flex min-w-0 flex-col gap-0.5">
              {run.items.map((message) => renderSystemRow(run, message, false))}
            </div>
          ),
        });
        return out;
      }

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
              divider={unreadDivider}
              renderItem={(message, attrs) => (
                <MessageScrollerItem messageId={message.id} style={attrs.style}>
                  <MessageRow
                    messageId={message.id}
                    selectionKey={message.clientMessageId}
                    enterKey={stableMessageKey(message)}
                    selectable={selectionActive && !message.deletedAt && !isSystemLogKind(message)}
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
                        canPin={canPin}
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
    });
  }, [
    align,
    canPin,
    conversationId,
    firstUnreadId,
    hasMore,
    onToggleSystemPack,
    scope,
    segments,
    selectedSet,
    selectionActive,
    showAuthor,
  ]);
}
