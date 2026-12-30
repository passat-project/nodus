import { ArrowDownIcon, ArrowUpIcon } from 'lucide-react';
import { useRef, type RefObject } from 'react';
import { ui, type UnreadBuckets } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { CountBadge, type CountBadgeTone } from '@nodus/ui/components/count-badge';
import {
  MESSAGE_SCROLLER_BUTTON_SURFACE_CLASS,
  MessageScrollerButton,
} from '@nodus/ui/components/message-scroller';
import { cn } from '@nodus/ui/lib/utils';

import { FeedCornerAnchors } from './feed-corner-buttons.js';
import {
  fastJumpToEnd,
  fastJumpToMessage,
  isMessageFullyVisible,
  scrollMessageIntoView,
} from './scroll-jump.js';
import type { UnreadThreadNavState } from './unread-thread-nav.js';
import type { FeedWindowApi } from './use-feed-window.js';

/**
 * Стрелка «вниз» ленты беседы (раунд 4, вердикты владельца): пока первое
 * непрочитанное НИЖЕ сгиба — ПЛАВНАЯ прокрутка к нему; первое непрочитанное
 * уже видно (дочитали до него или непрочитанных нет) — плавная прокрутка
 * в самый низ. Обе ветки — собственная анимация `scroll-jump` (#845): у
 * примитива встроенный скролл в конец мгновенный, из-за чего повторное
 * нажатие (плашка уже снята прочтением) телепортировало ленту. «Навигации
 * по одному сообщению вниз» НЕТ (вердикт раунда 4): один клик — одно
 * плавное движение к первой непрочитанной границе, следующий — в конец ленты.
 *
 * #132: чип-счётчик НЕпрочитанных на кнопке (модель Telegram): новые
 * сообщения копятся, пока читатель в истории; цифра гаснет с прочтением.
 * Канон счётчиков — моно 11px tabular-nums.
 * #236 (вердикт 07.10): заливка — ЦВЕТ СВОЕГО ПУЗЫРЯ (bubble-out), текст —
 * foreground пузыря: в тёмной теме синий+белый как в Telegram, в светлой —
 * читаемая пара своего пузыря (тон всей меты на пузыре, #127). Размер —
 * literal px, не rem-классы: при ui-scale 1.25 бейдж раздувало (h-4 = 20px
 * фактических). Раунд 2 вердикта 07.10: бейдж ПО ЦЕНТРУ кнопки; цифровая
 * оптическая компенсация — измеренная пиксельным сканом (канон #143:
 * каркас шрифта центрируется браузером, не «чернила» — у JetBrains Mono
 * резерв над базовой линией больше).
 *
 * preventDefault выключает встроенный мгновенный scrollToEnd примитива во
 * всех ветках — прокрутку в конец ведёт наша анимация.
 */
/** Выбирает тон бейджа на стрелке навигации согласованно с 4-уровневой моделью внимания (#1511). */
function resolveScrollerBadgeTone(unread: UnreadBuckets | null | undefined): CountBadgeTone {
  if (!unread) return 'bubble';
  if (unread.urgent > 0) return 'primary';
  if (unread.important > 0) return 'danger';
  if (unread.normal > 0) return 'bubble';
  if (unread.quiet > 0) return 'muted';
  return 'bubble';
}

/** Цифровой бейдж-счётчик непрочитанных по центру верхней кромки кнопки (#132, #236, #1195). */
function UnreadCountBadge({ count, tone = 'bubble' }: { count: number; tone?: CountBadgeTone }) {
  if (count <= 0) return null;
  return (
    <span
      data-slot="feed-unread-badge"
      className="absolute left-1/2 top-0 z-10 -translate-x-1/2 -translate-y-1/2"
    >
      <CountBadge count={count} size="md" tone={tone} />
    </span>
  );
}

export function FeedScrollerButton({
  firstUnreadId = null,
  viewportRef,
  unreadCount = 0,
  unread = null,
  onBeforeNavigate,
  feedWindow = null,
  threadUnread = null,
  conversationId,
  threadRootId = null,
  unreadReactionsCount = 0,
  unreadMentionsCount = 0,
  readOnly = false,
  onOpenThread,
}: {
  /** Таргет стрелки без плашки (ленты каналов/тредов): id первого
   *  непрочитанного корня. В беседе цель берётся из DOM-якоря плашки. */
  firstUnreadId?: string | null;
  viewportRef: RefObject<HTMLElement | null>;
  unreadCount?: number;
  /** Четырёхуровневые бакеты беседы для цвета счётчика на кнопке (включая `quiet`). */
  unread?: UnreadBuckets | null;
  /** Перед навигацией (к первому непрочитанному или в конец): плашка
   *  непрочитанных переставляется на живую границу — её движение скрывает
   *  начинающаяся анимация прокрутки (#845). Цель скролла берётся из DOM-якоря
   *  самой плашки (`data-divider-for`), поэтому рассинхрона быть не может. */
  onBeforeNavigate?: () => void;
  /** Механика окна ленты (#1134): цель вне окна DOM — перелёт ведёт таблица
   *  окна, окно следует за экраном. */
  feedWindow?: FeedWindowApi | null;
  /** Режим канала (#1297): когда корневые посты прочитаны, но есть непрочитанные
   *  обсуждения — кнопка видна даже внизу ленты, показывает направление к ближайшему
   *  треду и счётчик непрочитанных обсуждений, а по клику перелетает и открывает тред. */
  threadUnread?: UnreadThreadNavState | null;
  /** Идентификатор беседы для стопки кнопок-якорей `@` и `♥` (#1845). */
  conversationId?: string;
  /** Корневой пост треда (если кнопка живёт внутри панели обсуждения, #1845). */
  threadRootId?: string | null;
  /** Начальное число непросмотренных реакций беседы из списка бесед (#1845). */
  unreadReactionsCount?: number;
  /** Начальное число непрочитанных упоминаний беседы из списка бесед (#1845). */
  unreadMentionsCount?: number;
  /** Режим только чтения — кнопки-якоря и гашение реакций скрыты. */
  readOnly?: boolean;
  /** Открыть панель треда канала при переходе к якорю внутри обсуждения (#1845). */
  onOpenThread?: (rootId: string) => void;
}) {
  /** Живая граница непрочитанных — по рефу: `onBeforeNavigate` (синк плашки)
   *  перерисовывает хост ДО навигации, и замыкание клика держит устаревший id
   *  — уже прочитанное сообщение. С окном ленты клетка плашки может быть
   *  вне DOM, и запасная цель — именно эта строка. */
  const liveUnreadId = useRef(firstUnreadId);
  liveUnreadId.current = firstUnreadId;

  const isUnreadThreadMode = !firstUnreadId && Boolean(threadUnread && threadUnread.count > 0);
  const cornerAnchors = conversationId ? (
    <FeedCornerAnchors
      conversationId={conversationId}
      threadRootId={threadRootId}
      viewportRef={viewportRef}
      fallbackReactionsCount={unreadReactionsCount}
      fallbackMentionsCount={unreadMentionsCount}
      downButtonAlwaysVisible={isUnreadThreadMode}
      readOnly={readOnly}
      onOpenThread={onOpenThread}
    />
  ) : null;

  // В канале при отсутствии непрочитанных корневых постов и наличии непрочитанных
  // обсуждений кнопка активна всегда (даже у самого низа ленты, #1297).
  const badgeTone = resolveScrollerBadgeTone(unread);
  if (isUnreadThreadMode && threadUnread) {
    return (
      <>
        {cornerAnchors}
        <Button
          type="button"
          variant="secondary"
          size="icon-lg"
          data-slot="message-scroller-button"
          data-mode="unread-thread"
          data-direction={threadUnread.direction}
          data-active="true"
          title={ui.chat.scrollToUnreadThread}
          onClick={threadUnread.onNavigate}
          className={cn(MESSAGE_SCROLLER_BUTTON_SURFACE_CLASS, 'bottom-4')}
        >
          {threadUnread.direction === 'up' ? <ArrowUpIcon /> : <ArrowDownIcon />}
          <span className="sr-only">{ui.chat.scrollToUnreadThread}</span>
          <UnreadCountBadge count={threadUnread.count} tone={badgeTone} />
        </Button>
      </>
    );
  }

  const content = (
    <>
      <ArrowDownIcon />
      <span className="sr-only">{ui.chat.scrollToUnread}</span>
      <UnreadCountBadge count={unreadCount} tone={badgeTone} />
    </>
  );
  return (
    <>
      {cornerAnchors}
      <MessageScrollerButton
        onClick={(event) => {
          onBeforeNavigate?.();
          event.preventDefault();
          const viewport = viewportRef.current;
          if (!viewport) return;
          navigate();
          function navigate(): void {
            if (!viewport) return;
            const unreadId = liveUnreadId.current;
            // Цель — КЛЕТКА плашки (DOM-якорь после синка): плашка по построению
            // оказывается у верхней кромки, без рассинхрона с id сообщения.
            const dividerOf = (): HTMLElement | null =>
              viewport.querySelector<HTMLElement>('[data-divider-for]');
            const rowOf = (): HTMLElement | null =>
              unreadId
                ? viewport.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(unreadId)}"]`)
                : null;
            const anchor = dividerOf();
            const target = anchor ?? rowOf();

            // Граница уже полностью видна — едем в самый низ (единым плавным
            // Telegram-перелётом, без трёхэтапных рывков).
            if (target && isMessageFullyVisible(target, viewport)) {
              fastJumpToEnd(viewport, feedWindow, 'smooth');
              return;
            }

            // Цель есть в ленте (в DOM либо за окном): единый плавный 60-fps
            // Telegram-перелёт — если далеко, один раз монтирует окно у цели
            // и плавно доезжает последние ~1.25 экрана без пересборок DOM.
            if (unreadId && feedWindow) {
              const jumped = fastJumpToMessage(viewport, unreadId, feedWindow, {
                align: 'start',
                margin: (node) => (node.hasAttribute('data-divider-for') ? 14 : 48),
                findRow: () => dividerOf() ?? rowOf(),
              });
              if (jumped) return;
            }

            // Без окна ленты (либо граница вне кэша): в DOM есть цель — едем к
            // ней; иначе — плавно в конец ленты.
            if (target) {
              scrollMessageIntoView(() => (anchor ? dividerOf() : rowOf()), viewport, {
                align: 'start',
                margin: anchor ? 8 : 48,
                behavior: 'smooth',
                afterScroll: feedWindow?.afterScroll,
              });
              return;
            }
            fastJumpToEnd(viewport, feedWindow, 'smooth');
          }
        }}
      >
        {content}
      </MessageScrollerButton>
    </>
  );
}
