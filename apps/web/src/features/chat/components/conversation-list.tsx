import { BellOff, ChevronDown, Clock, EyeOff, Pin } from 'lucide-react';
import { Fragment, useMemo, useRef, type ReactNode } from 'react';
import type { ConversationListItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';
import { Skeleton } from '@nodus/ui/components/skeleton';
import { cn } from '@nodus/ui/lib/utils';

import { PriorityCountBadge, hasAnyUnread } from '../../../shared/chat/priority-count-badge.js';
import { isSystemLogKind } from '../../../shared/chat/system-log-collapse.js';

import { useAuthStore } from '../../../shared/auth-store.js';
import { isDesktopShell } from '../../../shared/desktop/desktop-bridge.js';
import { formatListTimestamp } from '../../../shared/lib/format.js';
import { chatConversationUrl } from '../../../shared/chat/messenger-nav.js';
import { openInNewTab } from '../../../shared/lib/tab-bridge.js';
import { AbsenceBadge } from '../../../shared/absences/absence-badge.js';
import { ConversationAvatar } from '../../../shared/chat/conversation-avatar.js';
import { directPeer } from '../../../shared/chat/conversations.js';
import { ReadTicks } from '../../../shared/chat/read-ticks.js';
import { useInfiniteSentinel } from '../../../shared/views/use-infinite-sentinel.js';
import {
  conversationTitle,
  isNotesConversation,
  sortByActivity,
  splitSearchConversations,
} from '../lib/conversations.js';
import { ConversationMenu } from './conversation-menu.js';
import { ConversationRowPreview } from './conversation-row-preview.js';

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
  const meId = useAuthStore((s) => s.user?.id);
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

  function renderRow(conversation: ConversationListItem, inPinnedArea = false) {
    const active = conversation.id === activeId;
    const last = conversation.lastMessage;
    // Галки «отправлено/прочитано» (#799, модель Telegram): только у СВОЕГО
    // последнего сообщения. Чужое последнее, удалённое, «Заметки» (собеседник
    // я сам) и черновик — без галок; «печатает…» галки не гасит (они про
    // последнее сообщение, а не про превью).
    //
    // Одна галка = отправлено, она есть всегда. Две = прочитано: только при
    // другом участнике (membersCount > 1). В одиночной беседе/канале сервер
    // ставит автору readAt=createdAt (он единственный участник), и readAt сам
    // по себе там — не доказательство прочтения (канон пузыря — readBy, #102):
    // иначе выходило бы ложное «просмотрено» вместо честного «отправлено».
    const showTicks =
      last !== null &&
      meId !== undefined &&
      !isSystemLogKind(last) &&
      last.author.id === meId &&
      last.deletedAt === null &&
      !conversation.draft?.text &&
      !isNotesConversation(conversation, meId);
    const read = last !== null && last.readAt !== null && conversation.membersCount > 1;
    return (
      <ConversationMenu key={conversation.id} conversation={conversation}>
        <button
          type="button"
          data-row
          onClick={() => onSelect(conversation)}
          // Средний клик — беседа в НОВОЙ вкладке портала (#1038, фон; только
          // в оболочке: в браузере у кнопки штатного middle-click нет).
          onMouseDown={(event) => {
            if (isDesktopShell() && event.button === 1) event.preventDefault();
          }}
          onAuxClick={(event) => {
            if (!isDesktopShell() || event.button !== 1) return;
            event.preventDefault();
            // Вкладка — по типу беседы (#1062): чат задачи сразу на своём списке.
            openInNewTab(chatConversationUrl(conversation.id, { type: conversation.type }), {
              focus: false,
            });
          }}
          aria-current={active}
          className={cn(
            // МЯГКИЙ ховер у ВСЕХ строк (вердикт владельца 24.09.2026: подсветка
            // не должна быть прямоугольной).
            // ГЕОМЕТРИЯ подсветки (вердикт владельца 24.09.2026): у закреплённых
            // ховер = РОВНО внутренняя область рамки (без внутренних зазоров),
            // у остальных — с тем же боковым зазором 5px (mx-1), что и у рамки:
            // все подсветки списка стоят на одной вертикали. Ритм текста единый
            // (mx + border + px = 1rem обычной строки px-4): аватары и время
            // вне рамки и внутри — на одной вертикали на любом шаге --ui-scale.
            // Строки с 2-строчным превью и на мобильном, и на ПК (канон Bitrix24 / Telegram, #456).
            'flex items-start rounded-lg text-left transition-colors [contain-intrinsic-size:auto_4.25rem] [content-visibility:auto] hover:bg-accent/40',
            compact ? 'gap-2.5 py-2' : 'gap-3 py-3 md:py-2.5',
            inPinnedArea
              ? 'w-full rounded-[calc(var(--radius-xl)-1px)] px-[calc(0.75rem-1px)]'
              : // Ширина = 100% минус боковые поля 5px: кнопка — inline-level
                // элемент (w-auto сжимается по контенту — баг-вердикт владельца
                // 24.09), а w-full поверх полей давал «100% + поля» и
                // горизонтальное переполнение списка.
                cn('mx-1 w-[calc(100%-0.5rem)]', compact ? 'px-2.5' : 'px-3'),
            active && 'bg-accent/60 hover:bg-accent/60',
          )}
        >
          <ConversationAvatar
            conversation={conversation}
            meId={meId}
            className={compact ? 'mt-0.5 size-9' : 'mt-0.5 size-12 md:size-10'}
            presenceRing={active ? 'accent' : 'card'}
          />
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline justify-between gap-2">
              <span className="flex min-w-0 items-center gap-1">
                <span className="truncate text-[15px] leading-snug font-medium md:text-sm md:leading-normal">
                  {conversationTitle(conversation, meId)}
                </span>
                {conversation.entityClosed ? (
                  <span className="inline-flex h-5 shrink-0 items-center rounded bg-muted px-1.5 text-[11px] leading-none font-medium text-muted-foreground">
                    {conversation.type === 'letter'
                      ? ui.chat.projectSpace.closedLetterBadge
                      : ui.chat.projectSpace.closedTaskBadge}
                  </span>
                ) : null}
                {/* Собеседника нет на месте (#1097): значок причины справа от
                      имени — пальма, больница, самолёт; подсказка — по какое число. */}
                {conversation.type === 'direct' ? (
                  <AbsenceBadge userId={directPeer(conversation, meId)?.id} />
                ) : null}
                {/* Состояния из ПКМ-меню (реф Битрикс24): закреп, без
                      звука, «посмотреть позже». */}
                {conversation.pinned ? (
                  <Pin
                    aria-label={ui.chat.convMenuPin}
                    className="size-3 shrink-0 text-muted-foreground"
                    strokeWidth={1.75}
                  />
                ) : null}
                {conversation.muted ? (
                  <BellOff
                    aria-label={ui.chat.convMenuMute}
                    className="size-3 shrink-0 text-muted-foreground"
                    strokeWidth={1.75}
                  />
                ) : null}
                {conversation.snoozed ? (
                  <Clock
                    aria-label={ui.chat.convMenuViewLater}
                    className="size-3 shrink-0 text-muted-foreground"
                    strokeWidth={1.75}
                  />
                ) : null}
                {conversation.hidden ? (
                  <EyeOff
                    aria-label={ui.chat.convHiddenMark}
                    className="size-3 shrink-0 text-muted-foreground"
                    strokeWidth={1.75}
                  >
                    <title>{ui.chat.convHiddenMark}</title>
                  </EyeOff>
                ) : null}
              </span>
              {last ? (
                // Метка давности по модели Битрикс24 (#782): сегодня — время,
                // вчера — «Вчера», 2–6 дней — день недели, дальше — дата.
                // Время — первый flex-элемент: базовая линия группы совпадает
                // с временем (родительская строка — items-baseline), а галки
                // визуально стоят СЛЕВА от времени (flex-row-reverse) в его тон.
                // ИНВАРИАНТ ГЕОМЕТРИИ (#799, замерено на :4173): время прижато
                // к правому краю группы, галки наращивают её ЛЕВУЮ границу —
                // правый край времени стоит на одной вертикали у всех строк и
                // НЕ двигается при появлении второй галки (ширина svg постоянна),
                // поэтому WS-квитанция не дёргает строку. Не переставлять
                // галки ПОСЛЕ времени и не менять ширину ReadTicks.
                <span className="flex shrink-0 flex-row-reverse items-center gap-1 text-muted-foreground">
                  <span className="shrink-0 whitespace-nowrap font-mono text-label-sm tabular-nums">
                    {formatListTimestamp(last.createdAt)}
                  </span>
                  {showTicks ? <ReadTicks read={read} /> : null}
                </span>
              ) : null}
            </span>
            <span className="mt-0.5 flex items-center justify-between gap-2">
              <ConversationRowPreview conversation={conversation} />
              {/* «Посмотреть позже» прячет счётчик до нового сообщения; тон — по важности (#456). */}
              {!conversation.snoozed && hasAnyUnread(conversation.unread) ? (
                <PriorityCountBadge unread={conversation.unread} size="sm" />
              ) : null}
            </span>
          </span>
        </button>
      </ConversationMenu>
    );
  }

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
              {renderRow(conversation)}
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
              {renderRow(conversation)}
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
                  {renderRow(conversation, true)}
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
              {renderRow(conversation)}
            </Fragment>
          ))}
        </>
      )}
      {hasNextPage ? <div ref={sentinelRef} aria-hidden className="h-px" /> : null}
      {closedButton ? <div className="mt-2 px-2 pb-2">{closedButton}</div> : null}
    </div>
  );
}
