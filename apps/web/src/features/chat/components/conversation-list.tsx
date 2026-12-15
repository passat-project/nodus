import { ChevronDown } from 'lucide-react';
import { Fragment, useMemo, useRef, type ReactNode } from 'react';
import type { ConversationListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

import { useInfiniteSentinel } from '../../../shared/views/use-infinite-sentinel.js';
import { sortByActivity, splitSearchConversations } from '../lib/conversations.js';
import { ConversationListRow } from './conversation-list-row.js';

/**
 * Список бесед мессенджера (механика Телеграма, грамматика «Инструмента»):
 * ЕДИНЫЙ список по активности, БЕЗ секций-заголовков (вердикт владельца
 * 2026-09-10, раунд 2: чаты перемешиваются по свежести) — тип строки читается
 * маркером на аватаре; непрочитанные — чип danger, время и превью —
 * моно/усечённые. Активная беседа — плоская заливка (без теней).
 * Превью строки (#87): «печатает…» (эфемерно, Telegram-модель) → черновик
 * важнее последнего сообщения (модель Telegram/Slack «Черновик: …»),
 * надгробие — «Сообщение удалено».
 * Закреплённые беседы (#96, вердикт владельца 24.09.2026, реф Битрикс24) —
 * ведущая группа сверху, обрамлённая hairline-рамкой со скруглением
 * (без заголовка-секции и без заливки).
 */

export function ConversationList({
  conversations,
  isLoading,
  activeId,
  emptyLabel,
  onSelect,
  hasNextPage,
  isFetchingNextPage,
  onLoadMore,
  header,
  compact = false,
  directSectionLabel,
  showClosedToggle,
  includeClosed,
  onToggleIncludeClosed,
}: {
  conversations: ConversationListItem[];
  isLoading: boolean;
  activeId?: string;
  /** Текст пустой вкладки (напр. «Нет активных обсуждений задач»). */
  emptyLabel?: string;
  onSelect: (conversation: ConversationListItem) => void;
  /** Курсорная подгрузка вкладки (#252): sentinel у дна списка. */
  hasNextPage?: boolean;
  isFetchingNextPage?: boolean;
  onLoadMore?: () => void;
  /** Секция над списком бесед внутри общего скролла (#1589). */
  header?: ReactNode;
  /** Единый компактный ритм для результатов поиска (`size-9`, отступы как у секции сотрудников). */
  compact?: boolean;
  /** Заголовок секции найденных бесед по названию (когда сверху показаны сотрудники, #1589). */
  directSectionLabel?: string;
  /** Показать кнопку «Завершённые» внизу списка (вкладки «Задачи» и «Письма», #456). */
  showClosedToggle?: boolean;
  includeClosed?: boolean;
  onToggleIncludeClosed?: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  useInfiniteSentinel(scrollRef, sentinelRef, { hasNextPage, isFetchingNextPage, onLoadMore });
  const { searchSplit, sorted } = useMemo(() => {
    // O(1) проверка черновиков через Set + мемоизация сортировки (#1431 вместо O(N² log N)).
    const draftIds = new Set<string>();
    for (const c of conversations) {
      if (c.draft?.text) draftIds.add(c.id);
    }
    const hasDraft = (conversationId: string) => draftIds.has(conversationId);
    const hasMemberMatches = conversations.some((c) => c.searchMatch === 'member');
    const split = hasMemberMatches ? splitSearchConversations(conversations, hasDraft) : null;
    return {
      searchSplit: split,
      sorted: split ? [] : sortByActivity(conversations, hasDraft),
    };
  }, [conversations]);

  if (isLoading && !header) {
    return (
      <div className="flex flex-col gap-2 p-3">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-[68px] w-full" />
        ))}
      </div>
    );
  }
  const closedButton =
    showClosedToggle && onToggleIncludeClosed ? (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onToggleIncludeClosed}
        className="w-full justify-start text-muted-foreground active:translate-y-0"
      >
        <ChevronDown
          className={cn('size-4 transition-transform', includeClosed && 'rotate-180')}
          strokeWidth={1.75}
        />
        {includeClosed ? ui.chat.projectSpace.hideClosed : ui.chat.projectSpace.showClosed}
      </Button>
    ) : null;

  if (conversations.length === 0 && !header) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 p-3">
        <Empty>
          <EmptyTitle>{emptyLabel}</EmptyTitle>
        </Empty>
        {closedButton ? <div className="w-48">{closedButton}</div> : null}
      </div>
    );
  }

  // Рамка закреплённых ЧАТОВ (#96, вердикт владельца 24.09.2026, реф
  // Битрикс24): закреплённые идут ВЕДУЩЕЙ группой (sortByActivity: pinned —
  // первыми), и именно эта группа обрамляется hairline-рамкой (без заливки).
  // Механика и сортировка закрепов не меняются — группировка ЧИСТО визуальная;
  // нет закреплённых — нет и рамки. Это НЕ пин-бар сообщений (pin-bar.tsx):
  // закреплённые сообщения живут отдельным механизмом и здесь не участвуют.
  let pinnedCount = 0;
  while (pinnedCount < sorted.length && sorted[pinnedCount]?.pinned) pinnedCount += 1;
  const pinnedRows = sorted.slice(0, pinnedCount);

  return (
    <div
      ref={scrollRef}
      className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto pb-24 md:pb-0"
      data-no-scrollbar
    >
      {header}
      {/* overflow-x-hidden: горизонтального скролла в списке быть не должно
          (вертикальный скроллер по CSS Overflow вычисляет вторую ось в auto —
          gotchas); источник переполнения убран (строки без w-full поверх
          полей), скрытие — страховка. */}
      {/* Область закреплённых (вердикт владельца 24.09.2026, реф Битрикс24):
          ТОЛЬКО РАМКА — hairline-граница со скруглением (заливки нет) — вокруг
          ведущей группы закреплённых строк; рамка смещена от наружных границ
          списка ОДИНАКОВО (mx-1 и mt-1 = 5px со всех сторон, вердикт владельца:
          «зазоры сверху такие же, как слева и справа»). Паддинга у рамки НЕТ:
          ховер строки занимает ровно её внутреннюю область (вердикт: «без
          внутренних зазоров при выделении»), скругление строки = внутренний
          радиус рамки. Строки внутри — на общем ритме текста списка, с мягким
          ховером и СЕПАРАТОРАМИ между строками, как в остальном списке. */}
      {searchSplit ? (
        <>
          {searchSplit.direct.length > 0 && directSectionLabel ? (
            <div
              className={cn(
                'pt-2.5 pb-1 text-label-sm font-medium text-muted-foreground',
                compact ? 'px-3.5' : 'px-4',
              )}
            >
              {directSectionLabel}
            </div>
          ) : null}
          {searchSplit.direct.map((conversation, index) => (
            <Fragment key={conversation.id}>
              {index > 0 ? (
                <div
                  aria-hidden
                  data-sep
                  className={cn('border-t border-border/60', compact ? 'mx-3.5' : 'mx-4')}
                />
              ) : null}
              <ConversationListRow
                conversation={conversation}
                activeId={activeId}
                compact={compact}
                onSelect={onSelect}
              />
            </Fragment>
          ))}
          {/* Секция общих бесед с найденным сотрудником (#1196): визуально
              отделяет группы, каналы и проекты, найденные только по участию. */}
          <div
            data-slot="member-chats-section"
            className={cn(
              'pt-2.5 pb-1 text-label-sm font-medium text-muted-foreground',
              compact ? 'px-3.5' : 'px-4 pt-3',
            )}
          >
            {ui.chat.searchMemberChatsSection}
          </div>
          {searchSplit.member.map((conversation, index) => (
            <Fragment key={conversation.id}>
              {index > 0 ? (
                <div
                  aria-hidden
                  data-sep
                  className={cn('border-t border-border/60', compact ? 'mx-3.5' : 'mx-4')}
                />
              ) : null}
              <ConversationListRow
                conversation={conversation}
                activeId={activeId}
                compact={compact}
                onSelect={onSelect}
              />
            </Fragment>
          ))}
        </>
      ) : (
        <>
          {pinnedRows.length === 0 && sorted.length > 0 && directSectionLabel ? (
            <div
              className={cn(
                'pt-2.5 pb-1 text-label-sm font-medium text-muted-foreground',
                compact ? 'px-3.5' : 'px-4',
              )}
            >
              {directSectionLabel}
            </div>
          ) : null}
          {pinnedRows.length > 0 ? (
            <div
              data-slot="pinned-chats"
              className="mx-1 mt-1 mb-2 flex flex-col rounded-xl border border-border"
            >
              {pinnedRows.map((conversation, index) => (
                <Fragment key={conversation.id}>
                  {index > 0 ? (
                    <div
                      aria-hidden
                      data-sep
                      className="mx-[calc(0.75rem-1px)] border-t border-border/60"
                    />
                  ) : null}
                  <ConversationListRow
                    conversation={conversation}
                    activeId={activeId}
                    compact={compact}
                    inPinnedArea
                    onSelect={onSelect}
                  />
                </Fragment>
              ))}
            </div>
          ) : null}
          {/* Сепараторы между строками (реф Битрикс24, вердикт владельца
              24.09.2026): hairline НЕ на всю ширину колонки — по бокам отступ
              mx-4 (по началу текста строк), поэтому линии читаются разделителями
              строк, а не границами колонки. При ховере строки СОСЕДНИЕ сепараторы
              исчезают (data-row/data-sep + globals.css: подсветка «поглощает»
              разделитель, как в Битриксе). */}
          {sorted.slice(pinnedCount).map((conversation, index) => (
            <Fragment key={conversation.id}>
              {index > 0 ? (
                <div
                  aria-hidden
                  data-sep
                  className={cn('border-t border-border/60', compact ? 'mx-3.5' : 'mx-4')}
                />
              ) : null}
              <ConversationListRow
                conversation={conversation}
                activeId={activeId}
                compact={compact}
                onSelect={onSelect}
              />
            </Fragment>
          ))}
        </>
      )}
      {hasNextPage ? <div ref={sentinelRef} aria-hidden className="h-px" /> : null}
      {closedButton ? <div className="mt-2 px-2 pb-2">{closedButton}</div> : null}
    </div>
  );
}
