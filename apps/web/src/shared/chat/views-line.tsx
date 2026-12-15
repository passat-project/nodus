import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ChatMessage, ConversationListItem, UserRef } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';
import { Popover, PopoverAnchor, PopoverContent } from '@nodus/ui/components/popover';
import { PersonAvatar } from '../ui/person-avatar.js';
import { formatTime, shortPersonName } from '../lib/format.js';
import { useAuthStore } from '../auth-store.js';
import { cachedConversation, useConversations } from './chat-queries.js';
import { isNotesConversation } from './conversations.js';
import { formatDayLabel } from './message-groups.js';
import { ReadTicks } from './read-ticks.js';
import { isSystemLogKind } from './system-log-collapse.js';

/**
 * Pill просмотров СВОЕГО последнего обычного сообщения (#102, #132, #1516):
 * рендерится последним элементом ленты; автор нижнего несистемного сообщения
 * ленты в метке не показывается (чтобы квитанция не читалась как «автор
 * просмотрел своё же сообщение»). Системные логи и «Заметки» исключены.
 * Один компонент для трёх лент: беседа, тред (только `replies`), лента канала.
 */

/** Своё последнее живое несистемное сообщение в окне ленты (#1516). */
export function lastOwnMessage(
  messages: readonly ChatMessage[],
  meId: string | undefined,
): ChatMessage | null {
  return (
    [...messages]
      .reverse()
      .find((m) => m.author.id === meId && !m.deletedAt && !isSystemLogKind(m)) ?? null
  );
}

/** Последнее несистемное сообщение в окне ленты (системный лог не перекрывает
 *  обычного автора нижнего пузыря, #1516). */
function lastRegularMessage(messages: readonly ChatMessage[]): ChatMessage | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const item = messages[i]!;
    if (!isSystemLogKind(item)) return item;
  }
  return undefined;
}

/** Зрители для метки, висящей ПОД последним сообщением ленты (модель
 *  Битрикс24, вердикт раунда 4): автор сообщения, под которым висит метка,
 *  никогда не показывается в её тексте — иначе квитанция своих просмотров
 *  читается как «автор прочитал своё же сообщение». Если после фильтра
 *  зрителей не осталось — метку не показываем вовсе. */
export function viewersForFeedTail(
  lastOwn: ChatMessage,
  lastInFeed: ChatMessage | undefined,
): UserRef[] {
  if (!lastInFeed || lastInFeed.id === lastOwn.id) return lastOwn.readBy;
  return lastOwn.readBy.filter((v) => v.id !== lastInFeed.author.id);
}

/** Попап посмотревших (вверх от якоря): аватарки + Имя Фамилия, скролл для
 *  длинных. #132 р.2: якорь — КНОПКА «ещё N» (левый край попапа = левый край
 *  слова), заголовка «Кто просмотрел» нет — список самодостаточен. */
export function ViewsPopup({
  anchor,
  viewers,
  onClose,
}: {
  anchor: HTMLElement | null;
  viewers: UserRef[];
  onClose: () => void;
}) {
  // virtualRef пересобирается под текущий якорь; anchor=null → закрыт.
  const virtualRef = useMemo(() => ({ current: anchor }), [anchor]);
  return (
    <Popover
      open={anchor !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <PopoverAnchor virtualRef={virtualRef} />
      {/* Автофокус контента НЕ отменяем (раунд 4): с preventDefault фокус
          оставался на кнопке pill — «вне оверлей-слоя» — и «вечный курсор»
          крал его в композер, а DismissableLayer закрывал попап по focus
          outside («мгновенно пропадает»). С автофокусом активный элемент —
          сам попап (role=dialog), гард кражи молчит. */}
      <PopoverContent side="top" align="start" alignOffset={0} sideOffset={8} className="w-64 p-0">
        <ViewsPopupBody viewers={viewers} />
      </PopoverContent>
    </Popover>
  );
}

/** Единая фиксированная целая высота видимой и резервной пилюли «Просмотрено» (#1525):
 *  строго `h-[1.2rem]` (24 px на `--ui-scale: 1.25`), `whitespace-nowrap` и `overflow-hidden`
 *  удерживают `Δh = 0 px` при переключении «резерв ↔ видимая плашка», независимо от
 *  шрифта `font-mono`, кнопок в группах или узкой ширины шторки задачи. */
const VIEWS_PILL_BASE =
  'views-pill flex h-[1.2rem] max-w-full items-center gap-1.5 overflow-hidden rounded-full px-2.5 text-label leading-none whitespace-nowrap';

function ReservedViewsSlot({ className }: { className?: string }) {
  return (
    <div
      key="views-reserved"
      data-slot="views-reserved"
      aria-hidden
      className={cn('w-fit max-w-full invisible', className)}
    >
      <div className={VIEWS_PILL_BASE}>
        <ReadTicks read />
        <span>{'\u00A0'}</span>
      </div>
    </div>
  );
}

function ViewsPopupBody({ viewers }: { viewers: UserRef[] }) {
  return (
    <div data-slot="views-popup" className="flex flex-col">
      <div className="max-h-64 overflow-y-auto px-1.5 py-1.5">
        {viewers.map((viewer) => (
          <span key={viewer.id} className="flex items-center gap-2 rounded-lg px-1.5 py-1.5">
            <PersonAvatar
              name={viewer.displayName}
              avatarUrl={viewer.avatarUrl}
              decorative
              className="size-6 shrink-0"
            />
            <span className="min-w-0 truncate text-sm">{shortPersonName(viewer.displayName)}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

/**
 * Метка просмотров своего последнего сообщения внизу ленты (беседа, канал, тред).
 * Принимает `conversation` от хоста и падает на кэши списка (`cachedConversation`),
 * чтобы работать и вне первой страницы списка (чаты задач, писем, проектов, папок, #1516).
 */
export function ConversationViewsLine({
  conversationId,
  conversation: conversationProp,
  messages,
  className,
}: {
  conversationId: string;
  /** Объект беседы от хоста (при наличии — не зависит от 1-й страницы списка). */
  conversation?: ConversationListItem | null;
  /** Окно ленты хоста: метка рендерится ПОСЛЕДНИМ элементом ленты. */
  messages: readonly ChatMessage[];
  className?: string;
}) {
  const me = useAuthStore((s) => s.user);
  const queryClient = useQueryClient();
  const { data } = useConversations();
  const conversation =
    conversationProp ??
    data?.items.find((c) => c.id === conversationId) ??
    cachedConversation(queryClient, conversationId) ??
    null;
  const [popupAnchor, setPopupAnchor] = useState<HTMLElement | null>(null);
  /** Чем открыт попап (пачка C, вердикт 29.09): клик по ИМЕНИ — весь список
   *  просмотревших; клик по «ещё N» — ТОЛЬКО остальные (названный текстом
   *  сотрудник не дублируется ни счётчиком, ни списком). */
  const [popupMode, setPopupMode] = useState<'all' | 'rest'>('rest');
  const nameRef = useRef<HTMLButtonElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);

  const lastOwn = lastOwnMessage(messages, me?.id);
  const lastRegular = lastRegularMessage(messages);
  const viewers =
    conversation && conversation.type !== 'direct' && lastOwn
      ? viewersForFeedTail(lastOwn, lastRegular)
      : [];

  // Сбрасываем открытый попап при смене беседы, исчезновении зрителей или когда
  // в режиме «ещё N» остался ≤ 1 зритель — иначе попап мог открыться пустым или
  // на отсоединённом DOM-якоре (#1516).
  useEffect(() => {
    setPopupAnchor(null);
  }, [conversationId]);

  useEffect(() => {
    if (popupAnchor === null) return;
    if (viewers.length === 0 || (popupMode === 'rest' && viewers.length <= 1)) {
      setPopupAnchor(null);
    }
  }, [popupAnchor, popupMode, viewers.length]);

  // В пустой ленте резерв не нужен; при наличии хотя бы одного сообщения
  // (своего или чужого) всегда держим резерв высоты метки «Просмотрено»,
  // чтобы нижний зазор был постоянным и -bottom-2 пикера реакций не давал люфт.
  if (messages.length === 0) {
    return null;
  }
  if (!conversation || !lastOwn) {
    return <ReservedViewsSlot className={className} />;
  }
  // #132 р.2: якорь попапа — «ещё N» (левый край попапа = левый край слова);
  // одного зрителя — его имя.
  const openPopup = (mode: 'all' | 'rest') => {
    setPopupMode(mode);
    setPopupAnchor(mode === 'rest' ? (moreRef.current ?? nameRef.current) : nameRef.current);
  };

  // Личный чат: показываем время первого просмотра, попапа нет (модель Telegram).
  // «Заметки» с собой не имеют квитанций, а после чужого ответа собеседника
  // метка под его пузырём не показывается (#1516).
  if (conversation.type === 'direct') {
    if (isNotesConversation(conversation, me?.id)) {
      return <ReservedViewsSlot className={className} />;
    }
    if (lastRegular && lastRegular.id !== lastOwn.id) {
      return <ReservedViewsSlot className={className} />;
    }
    if (lastOwn.readAt === null) return <ReservedViewsSlot className={className} />;
    const day = formatDayLabel(lastOwn.readAt);
    const humanDay = day.charAt(0).toLowerCase() + day.slice(1);
    return (
      <div key="views-visible-direct" className={cn('w-fit max-w-full', className)}>
        <div
          className={cn(
            VIEWS_PILL_BASE,
            'bg-card/70 text-muted-foreground shadow-none backdrop-blur-sm',
          )}
        >
          <ReadTicks read />
          <span className="min-w-0 overflow-hidden text-ellipsis">
            {ui.chat.readByLabel}: {humanDay}, {formatTime(lastOwn.readAt)}
          </span>
        </div>
      </div>
    );
  }

  if (viewers.length === 0) return <ReservedViewsSlot className={className} />;
  const first = viewers[0]!;
  const more = viewers.length - 1;

  return (
    <div key="views-visible-group" className={cn('w-fit max-w-full', className)}>
      <div
        className={cn(
          VIEWS_PILL_BASE,
          'bg-card/70 text-muted-foreground shadow-none backdrop-blur-sm',
        )}
      >
        <ReadTicks read />
        <span className="shrink-0">{ui.chat.readByLabel}:</span>
        <button
          ref={nameRef}
          type="button"
          className="min-w-0 shrink overflow-hidden rounded-full text-ellipsis hover:text-foreground"
          onClick={() => openPopup('all')}
        >
          {shortPersonName(first.displayName)}
        </button>
        {/* #132 р.2: союз «и» — обычный текст (I15: ключ andConjunction —
            замечание валидатора, не хардкод); подчёркнута и кликабельна
            только часть «ещё N» (как в Телеграме). Пачка C (вердикт 29.09):
            «ещё N» = ОСТАЛЬНЫЕ (N = all − названный) — названный сотрудник
            не дублируется ни счётчиком, ни попапом. */}
        {more > 0 ? (
          <>
            <span className="shrink-0">{ui.chat.andConjunction}</span>
            <button
              ref={moreRef}
              type="button"
              className="shrink-0 rounded-full font-mono underline decoration-dotted underline-offset-2 tabular-nums hover:text-foreground"
              onClick={() => openPopup('rest')}
            >
              {ui.chat.andMore} {more}
            </button>
          </>
        ) : null}
      </div>
      <ViewsPopup
        anchor={popupAnchor}
        viewers={popupMode === 'rest' ? viewers.slice(1) : viewers}
        onClose={() => setPopupAnchor(null)}
      />
    </div>
  );
}
