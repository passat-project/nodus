import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { PAGINATION_MAX_LIMIT, type ChatMessage } from '@nodus/contracts';

import { isUserActive } from '../attention/attention-store.js';
import { useIsTabActive } from '../lib/tab-context.js';
import { useConversationMessages } from './chat-queries.js';

import type { FeedPosition } from './feed-position-store.js';
import { useFeedPositionStore } from './feed-position-store.js';
import { isAtBottom } from './use-incoming-follow.js';
import { ensureOlderPage } from './messages-history.js';
import { isScrollAnimating, isScrollOwned } from './scroll-owner.js';
import type { FeedWindowApi } from './use-feed-window.js';

/**
 * Память места чтения ленты (#1135, модель Telegram Desktop `scrollTopItem` +
 * `scrollTopOffset`): «сообщение у верхнего края экрана + смещение от края».
 *
 * - **Запись** (`useFeedPositionMemory`): при прокрутке (с паузой 200 мс), на
 *   уходе со страницы и при размонтировании ленты — переключение беседы,
 *   переход по ссылке из сообщения, закрытие Nodus. У самого низа места нет:
 *   запись снимается, беседа открывается как раньше.
 * - **Восстановление** (`FeedPositionAnchor`): лента сначала монтирует окно
 *   вокруг цели (`FeedWindowApi.reveal`) и лишь затем ставит прокрутку по
 *   живой геометрии строки — до отрисовки кадра, без мелькания низа.
 * - **После перезапуска** кэш пуст: цель ищется в загруженных сообщениях
 *   (`resolveFeedPosition`); старше кэша — историю дотягивает страницами хост
 *   (conversation-pane), с потолком; не нашли — обычное открытие.
 *
 * Пока ленту ведёт якорь открытия, запись выключена: восстановленное место не
 * перезаписывается положением «до якоря».
 */

/** Первый видимый ряд: сообщение, чей низ ниже верхнего края экрана; место —
 *  его верх от края (px). null — экран вне строк (распорки окна). */
export function feedPositionOf(
  viewport: HTMLElement,
  seqOf: (messageId: string) => number | undefined,
): Omit<FeedPosition, 'at'> | null {
  const edge = viewport.getBoundingClientRect().top;
  for (const row of viewport.querySelectorAll<HTMLElement>('[data-message-id]')) {
    const top = row.getBoundingClientRect().top;
    if (top + row.getBoundingClientRect().height > edge) {
      const messageId = row.dataset.messageId ?? '';
      return messageId ? { messageId, seq: seqOf(messageId) ?? 0, offset: top - edge } : null;
    }
  }
  return null;
}

/** Максимальный `seq` строки, пересекающейся с видимой областью вьюпорта (#1611). */
export function maxVisibleSeqOf(
  viewport: HTMLElement,
  seqOf: (messageId: string) => number | undefined,
): number | null {
  const { top: vpTop, bottom: vpBottom } = viewport.getBoundingClientRect();
  let maxSeq: number | null = null;
  for (const row of viewport.querySelectorAll<HTMLElement>('[data-message-id]')) {
    const r = row.getBoundingClientRect();
    if (r.bottom <= vpTop || r.top >= vpBottom) continue;
    const seq = seqOf(row.dataset.messageId ?? '');
    if (seq !== undefined && seq > 0 && (maxSeq === null || seq > maxSeq)) maxSeq = seq;
  }
  return maxSeq;
}

export type FeedPositionTarget = { messageId: string; seq: number };

/**
 * Цель восстановления в загруженных сообщениях: само сообщение; удалено —
 * ближайший ряд НЕ НОВЕЕ места (то, что было над ним). null — все загруженные
 * ряды новее места (место старее кэша): решает хост — дотянуть историю либо
 * открыть как без места. `isRow` отделяет строки ленты от записей кэша без
 * строки (канал: ответы треда в ленте не рисуются).
 */
export function resolveFeedPosition(
  position: FeedPositionTarget,
  items: readonly ChatMessage[],
  isRow: (message: ChatMessage) => boolean = () => true,
): FeedPositionTarget | null {
  let older: ChatMessage | null = null;
  for (const message of items) {
    if (message.seq <= 0 || !isRow(message)) continue;
    if (message.id === position.messageId) return { messageId: message.id, seq: message.seq };
    if (message.seq <= position.seq && (!older || message.seq > older.seq)) older = message;
  }
  return older ? { messageId: older.id, seq: older.seq } : null;
}

export function useFeedPositionMemory({
  userId,
  scope,
  viewportRef,
  items,
  enabled = true,
  ignoreInitialOffset = false,
  unreadCount = 0,
  readSeq = null,
}: {
  userId: string | undefined;
  /** Scope ленты — тот же, что у решения об якоре открытия. */
  scope: string;
  viewportRef: RefObject<HTMLElement | null>;
  items: readonly ChatMessage[];
  /** Выключено, пока ленту ведёт якорь открытия. */
  enabled?: boolean;
  /** Лента открылась на автоматическом якоре непрочитанных (не на запомненном
   *  месте истории): пока пользователь сам не прокрутит ленту, стартовое
   *  положение у плашки не записывается в память места, чтобы повторный вход
   *  сдвинул ленту к новой границе непрочитанных (#1611). */
  ignoreInitialOffset?: boolean;
  /** Текущее число непрочитанных сообщений беседы (#1611). */
  unreadCount?: number;
  /** Актуальный знак прочтения (`effectiveReadSeq(serverReadSeq, localReadSeq)`, #1611):
   *  если при выходе граница прочтения видна на экране (читатель листал непрочитанные
   *  вниз, а не уходил в старую историю), место не запоминается — следующий вход
   *  поднимет новую плашку непрочитанных наверх экрана. */
  readSeq?: number | null;
}): void {
  const isTabActive = useIsTabActive();
  const seqById = useMemo(
    () => new Map(items.map((message) => [message.id, message.seq])),
    [items],
  );
  const latest = useRef({ enabled, userId, scope, seqById, unreadCount, readSeq, isTabActive });
  latest.current = { enabled, userId, scope, seqById, unreadCount, readSeq, isTabActive };
  // Пользователь сам ушёл вверх читать историю (или лента открылась на сохранённом месте).
  const userScrolledAwayRef = useRef(false);
  // Локальная память точного положения скролла для мгновенного восстановления
  // при возврате вкладки из React `<Activity mode="hidden">` (Р7 #1992).
  const activityScrollRef = useRef<{
    scrollTop: number;
    atBottom: boolean;
    userScrolledAway: boolean;
  } | null>(null);

  useLayoutEffect(() => {
    if (!enabled) return;
    const viewport = viewportRef.current;
    if (!viewport || viewport.clientHeight <= 0) return;
    const saved = activityScrollRef.current;
    if (saved) {
      activityScrollRef.current = null;
      viewport.scrollTop = saved.atBottom
        ? Math.max(0, viewport.scrollHeight - viewport.clientHeight)
        : saved.scrollTop;
      userScrolledAwayRef.current = saved.userScrolledAway;
      return;
    }
    userScrolledAwayRef.current = ignoreInitialOffset ? false : !isAtBottom(viewport);
  }, [enabled, ignoreInitialOffset, viewportRef]);

  const save = useCallback((): void => {
    const {
      enabled: on,
      userId: user,
      scope: key,
      seqById: seqs,
      unreadCount: unread,
      readSeq: readEdge,
      isTabActive: activeTab,
    } = latest.current;
    if (!on || !user || !activeTab) return;
    const viewport = viewportRef.current;
    // При `clientHeight <= 0` (свёрнутое окно или скрытая вкладка `<Activity>`)
    // геометрия обнулена — не пишем и не вызываем `store.clear` (Р7 #1992).
    if (!viewport || viewport.clientHeight <= 0) return;
    const store = useFeedPositionStore.getState();
    const maxVisible =
      unread > 0 && readEdge !== null ? maxVisibleSeqOf(viewport, (id) => seqs.get(id)) : null;
    const readingUnreadEdge =
      unread > 0 && readEdge !== null && maxVisible !== null && maxVisible >= readEdge;
    if (isAtBottom(viewport) || !userScrolledAwayRef.current || readingUnreadEdge) {
      store.clear(user, key);
      return;
    }
    const position = feedPositionOf(viewport, (id) => seqs.get(id));
    if (position) store.save(user, key, position);
  }, [viewportRef]);

  // Уход с ленты или скрытие `<Activity>`: layout-очистка идёт ДО `display: none`,
  // пока DOM-геометрия ещё живая — фиксируем точный `scrollTop` в локальный `activityScrollRef`.
  const saveRef = useRef(save);
  saveRef.current = save;
  useLayoutEffect(
    () => () => {
      const viewport = viewportRef.current;
      if (latest.current.enabled && viewport && viewport.clientHeight > 0) {
        activityScrollRef.current = {
          scrollTop: viewport.scrollTop,
          atBottom: isAtBottom(viewport),
          userScrolledAway: userScrolledAwayRef.current,
        };
      }
      saveRef.current();
    },
    [viewportRef],
  );

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    let timer = 0;
    const schedule = (): void => {
      // Во время фазы якоря открытия, программного перелёта или живой доводки
      // не принимаем программное событие `scroll` за ручной уход в историю (#1611).
      if (!latest.current.enabled || isScrollAnimating(viewport) || isScrollOwned(viewport)) return;
      if (isAtBottom(viewport)) {
        userScrolledAwayRef.current = false;
      } else if (isUserActive()) {
        userScrolledAwayRef.current = true;
      } else {
        // Фоновая прокрутка/рост ленты в неактивном окне не пишет место в истории (#1569).
        return;
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(save, 200);
    };
    viewport.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('pagehide', save);
    return () => {
      viewport.removeEventListener('scroll', schedule);
      window.removeEventListener('pagehide', save);
      window.clearTimeout(timer);
    };
  }, [save, viewportRef]);
}

/**
 * Открыть ленту на запомненном месте: окно монтируется вокруг цели, прокрутка
 * ставится по живой геометрии строки — до отрисовки. `onRestored` зовётся один
 * раз по готовым данным (false — цели в ленте нет, лента остаётся внизу).
 *
 * Восстановление исполняет проход геометрии хозяина окна
 * (`FeedWindowApi.restore`) — после layout-эффекта провайдера прокрутки,
 * который при первых данных применяет штатный прыжок «в конец» (у примитива
 * нет «без дефолта»). В layout-эффекте самого якоря ставить прокрутку нельзя:
 * дети в дереве раньше провайдера, и прыжок затирал бы восстановление.
 * Поэтому и ссылка на вьюпорт читается в момент исполнения, а не вызова.
 */
export function FeedPositionAnchor({
  position,
  items,
  isLoading,
  viewportRef,
  feedWindow,
  onRestored,
}: {
  position: FeedPositionTarget & { offset: number };
  items: readonly ChatMessage[];
  isLoading: boolean;
  viewportRef: RefObject<HTMLElement | null>;
  feedWindow: FeedWindowApi;
  onRestored: (restored: boolean) => void;
}): null {
  const done = useRef(false);
  useLayoutEffect(() => {
    if (done.current || isLoading || items.length === 0) return;
    done.current = true;
    const target = items.find((message) => message.id === position.messageId);
    const restored = Boolean(
      target &&
      feedWindow.restore(target.id, (row) => {
        const viewport = viewportRef.current;
        if (!viewport) return;
        viewport.scrollTop +=
          row.getBoundingClientRect().top - viewport.getBoundingClientRect().top - position.offset;
      }),
    );
    // Цель не встала (сообщение исчезло между решением и монтажом) — лента
    // открывается вниз; вниз её уже поставил штатный прыжок примитива.
    onRestored(restored);
  }, [feedWindow, isLoading, items, onRestored, position, viewportRef]);
  return null;
}

/**
 * Гейт места после перезапуска: кэш сообщений пуст, а запомненное место
 * старше первой страницы — история дотягивается страницами ДО монтажа ленты
 * (никаких квитанций прочтения и автодогона поверх чужого места). Хост держит
 * скелет, пока $hook возвращает undefined.
 *
 * undefined — ждём (первая страница/бэкфилл); null — места нет либо пришла
 * пора открывать как обычно: история кончилась или потолок бэкфилла — место
 * снимается; ошибка запроса без данных для места — место остаётся (отказ сети
 * не доказывает, что оно недостижимо): лента открывается как обычно; значение —
 * цель готова (само сообщение либо ближайший ряд не новее места). Загруженные
 * данные главнее ошибки: отказ фонового обновления не сбрасывает место на уже
 * открытой ленте.
 */
const BACKFILL_PAGE_LIMIT = 60;
const BACKFILL_TIME_LIMIT_MS = 6_000;

export function useFeedPositionGate({
  conversationId,
  scope,
  userId,
  position,
  isRow,
}: {
  conversationId: string;
  /** Scope памяти места — для снятия недостижимого места. */
  scope: string;
  userId: string | undefined;
  position: FeedPosition | null;
  /** Что является строкой ленты (канал: только корневые посты). */
  isRow: (message: ChatMessage) => boolean;
}): FeedPosition | null | undefined {
  const queryClient = useQueryClient();
  // Предикат — через реф: новая функция на каждом рендере хоста не должна
  // перезапускать бэкфилл.
  const isRowRef = useRef(isRow);
  isRowRef.current = isRow;
  // Наблюдатель кэша нужен только ради места: без него хук не активен.
  const { data, isError } = useConversationMessages(position ? conversationId : '');
  const attempts = useRef(0);
  const startedAt = useRef(0);
  const [gaveUp, setGaveUp] = useState(false);
  const [retryTick, setRetryTick] = useState(0);

  let ready: FeedPosition | null | undefined;
  if (!position) {
    ready = null;
  } else if (data !== undefined) {
    // Загруженные данные главнее ошибки: отказ фонового обновления не должен
    // сбрасывать якорь места на уже открытой ленте — иначе хост пересчитает
    // решение, смонтирует якорь непрочитанных, лента прыгнет к ним и
    // перезапишет место (воспроизведено живой пробой валидатора 2.1).
    const target = resolveFeedPosition(position, data.items, isRowRef.current);
    if (target) ready = { ...position, ...target };
    // Дотягивать историю через падающий эндпоинт не пытаемся: открываем как
    // обычно, место не трогаем — при следующем открытии попробуем снова.
    else if (data.nextCursor === null || gaveUp || isError) ready = null;
  } else if (isError) {
    // Первая страница не пришла (403, постоянный 5xx): ждать нечего —
    // лента открывается как обычно, тело само покажет состояние ошибки
    // (#1051). Место НЕ стираем: сетевой отказ не доказывает, что место
    // недостижимо — при следующем открытии попробуем снова.
    ready = null;
  }

  useEffect(() => {
    // Падающий эндпоинт страницами не дотягиваем: гейт уже отдал null —
    // открываем как обычно, место не трогаем.
    if (!position || !data || !userId || gaveUp || isError) return;
    if (resolveFeedPosition(position, data.items, isRowRef.current) || data.nextCursor === null)
      return;
    startedAt.current ||= Date.now();
    if (
      attempts.current >= BACKFILL_PAGE_LIMIT ||
      Date.now() - startedAt.current > BACKFILL_TIME_LIMIT_MS
    ) {
      useFeedPositionStore.getState().clear(userId, scope);
      setGaveUp(true);
      return;
    }
    attempts.current += 1;
    // Отказ сети прогресса не даёт: тик перезапускает попытку (счётчик растёт — потолок держит).
    // Качаем по максимуму контракта (100): восстановление глубокого места вдвое быстрее.
    void ensureOlderPage(queryClient, conversationId, null, PAGINATION_MAX_LIMIT).then((loaded) => {
      if (!loaded) setRetryTick((tick) => tick + 1);
    });
  }, [conversationId, data, gaveUp, isError, position, queryClient, retryTick, scope, userId]);

  return ready;
}
