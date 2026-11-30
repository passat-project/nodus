import { Loader2 } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ChatMessage } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { ensureOlderPage } from './messages-history.js';
import {
  captureHistoryAnchor,
  restoreHistoryAnchor,
  type HistoryAnchor,
} from './history-scroll-anchor.js';

/**
 * Догрузка истории при прокрутке ВВЕРХ (#307, модель Telegram/Битрикс24):
 * sentinel у верха ленты (IntersectionObserver, root=viewport, rootMargin —
 * предзапрос ДО упора в потолок) грузит страницу старее границы кэша и
 * преппендит её в плоский кэш (messages-history.ts).
 *
 * Сохранение позиции просмотра (#1125) — якорь-СТРОКА
 * (history-scroll-anchor.ts): перед страницей снимается первая видимая
 * строка, после преппенда (layout-effect на смену items, до отрисовки) лента
 * докручивается ровно на её сдвиг — на любой высоте прокрутки, включая нуль.
 * Единая механика для всех лент (беседа/посты канала/тред/витрина), включая
 * контейнеры без MessageScroller-примитива.
 *
 * Триггер — «по состоянию», а не только «по пересечению» (#1125):
 * IntersectionObserver срабатывает лишь при ПЕРЕСЕЧЕНИИ границы зоны, поэтому
 * короткая страница (сентинел остался в зоне) останавливала догрузку до отъезда
 * вниз и возврата. Теперь после КОММИТА СВОЕЙ страницы (геометрия свежая)
 * проверяется, остался ли сентинел в зоне: грузим следующую, пока не выйдет из
 * зоны или не кончится история. Проверка после коммита, а не сразу после ответа
 * сервера: страница ещё не отрисована, сентинел не сдвинулся — «в зоне»
 * устарело бы. Чужой преппенд (первая отрисовка ленты, прыжок назад) цепочку не
 * продолжает — его встречает наблюдатель.
 *
 * Каждый запуск — одна страница; коммит может прийти раньше конца полёта
 * (тогда полёт продолжит цепочку сам) или после (тогда продолжит layout-эффект)
 * — оба порядка дают один результат. Отказ сети — возврат по нарастающей паузе.
 *
 * Витрине «Избранного» нужен второй источник (страницы избранного) —
 * колбэк loadMore переопределяется хостом, механика сентинела общая.
 */

/** Зона предзапроса над верхом вьюпорта (px): страница приходит до упора в потолок. */
export const HISTORY_TRIGGER_PX = 600;
/** Повтор после отказа: секунда, дальше вдвое, потолок 8 секунд. */
const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 8_000;
/** Потолок продолжений за один триггер. Страница канала может состоять только
 *  из ответов тредов (высоты не добавляют) — цепочка тянется до первого поста;
 *  потолок режет её на пачки с паузой, чтобы выкачивание истории не шло без
 *  перерыва. */
export const MAX_AUTO_PAGES = 10;

export function useHistoryLoader({
  conversationId,
  threadRootId = null,
  viewportRef,
  hasMore,
  items,
  enabled = true,
  loadMore,
}: {
  conversationId: string;
  threadRootId?: string | null;
  viewportRef: RefObject<HTMLDivElement | null>;
  /** Есть ли история старее кэша (nextCursor !== null; витрина — ИЛИ favs). */
  hasMore: boolean;
  /** Текущие элементы: смена первого = точка компенсации. */
  items: readonly ChatMessage[];
  /** Лента пуста/грузится — сентинел не наблюдаем. */
  enabled?: boolean;
  /** Переопределение загрузки (витрина: история + страницы избранного). */
  loadMore?: () => Promise<boolean>;
}): { loadingOlder: boolean; topSentinel: ReactNode; loadOlder: () => Promise<boolean> } {
  const queryClient = useQueryClient();
  const [loadingOlder, setLoadingOlder] = useState(false);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const anchorRef = useRef<HistoryAnchor | null>(null);
  /** Якорь израсходован преппендом, коммит которого пришёл раньше конца полёта. */
  const anchorUsedRef = useRef(false);
  /** Преппенд коммитился, пока страница была в полёте: продолжить после полёта. */
  const continueAfterFlightRef = useRef(false);
  /** Страница положена в кэш и ждёт коммита: её преппенд продолжит цепочку. */
  const pendingCommitRef = useRef(false);
  /** Продолжений цепочки после одного триггера (наблюдатель, таймер, вызов снаружи). */
  const chainPagesRef = useRef(0);
  const prevItemsRef = useRef(items);
  const loadingRef = useRef(false);
  const hasMoreRef = useRef(hasMore);
  hasMoreRef.current = hasMore;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const failuresRef = useRef(0);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startLoadRef = useRef<() => Promise<boolean>>(() => Promise.resolve(false));
  const continueChainRef = useRef<() => void>(() => undefined);
  const loadOlderRef = useRef<() => Promise<boolean>>(() => Promise.resolve(false));

  /** Сентинел в зоне предзапроса — та же геометрия, что у наблюдателя: от
   *  HISTORY_TRIGGER_PX над верхним краем вьюпорта до его нижнего края.
   *  Выше зоны (читатель ушёл вниз) — не в зоне, цепочка гаснет. */
  const sentinelInZone = useCallback((): boolean => {
    const sentinel = sentinelRef.current;
    const viewport = viewportRef.current;
    // Нулевая высота — лента свёрнута или спрятана, геометрии нет.
    if (!sentinel || !viewport || viewport.clientHeight === 0) return false;
    const sentinelRect = sentinel.getBoundingClientRect();
    const viewportRect = viewport.getBoundingClientRect();
    return (
      sentinelRect.bottom > viewportRect.top - HISTORY_TRIGGER_PX &&
      sentinelRect.top < viewportRect.bottom
    );
  }, [viewportRef]);

  const loadPage = useCallback(async (): Promise<boolean> => {
    try {
      return await (loadMore?.() ?? ensureOlderPage(queryClient, conversationId, threadRootId));
    } catch {
      return false; // отказ фоновый: повторит таймер
    }
  }, [conversationId, loadMore, queryClient, threadRootId]);

  const scheduleRetry = useCallback((): void => {
    if (retryTimerRef.current !== null) return;
    const delay = Math.min(RETRY_BASE_MS * 2 ** failuresRef.current, RETRY_MAX_MS);
    failuresRef.current += 1;
    retryTimerRef.current = setTimeout(() => {
      retryTimerRef.current = null;
      if (enabledRef.current && hasMoreRef.current && sentinelInZone()) {
        void loadOlderRef.current();
      }
    }, delay);
  }, [sentinelInZone]);

  /** Продолжение «по состоянию» — только после коммита преппенда: геометрия свежая. */
  const continueChain = useCallback((): void => {
    if (!enabledRef.current || !hasMoreRef.current || !sentinelInZone()) return;
    if (chainPagesRef.current >= MAX_AUTO_PAGES) {
      scheduleRetry(); // пачка закрыта: пауза, затем новая цепочка
      return;
    }
    chainPagesRef.current += 1;
    void startLoadRef.current();
  }, [scheduleRetry, sentinelInZone]);
  continueChainRef.current = continueChain;

  /** Полёт одной страницы: якорь снят до запроса, расходуется преппендом. */
  const startLoad = useCallback((): Promise<boolean> => {
    if (loadingRef.current || !hasMoreRef.current) return Promise.resolve(false);
    loadingRef.current = true;
    anchorUsedRef.current = false;
    continueAfterFlightRef.current = false;
    pendingCommitRef.current = false;
    setLoadingOlder(true);
    const viewport = viewportRef.current;
    anchorRef.current = viewport ? captureHistoryAnchor(viewport) : null;
    const run = async (): Promise<boolean> => {
      const arrived = await loadPage();
      loadingRef.current = false;
      // Коммит преппенда уже прошёл — якорь израсходован; ещё нет — его
      // дождётся layout-эффект, он же продолжит цепочку. Отказ: преппенда не будет.
      pendingCommitRef.current = arrived && !anchorUsedRef.current;
      if (!arrived || anchorUsedRef.current) anchorRef.current = null;
      setLoadingOlder(false);
      if (arrived) {
        failuresRef.current = 0;
        if (continueAfterFlightRef.current) continueChainRef.current();
        return true;
      }
      // Граница ещё есть, а страница не пришла — сеть: вернёмся по таймеру
      // (он перепроверит зону).
      scheduleRetry();
      return false;
    };
    return run();
  }, [loadPage, scheduleRetry, viewportRef]);
  startLoadRef.current = startLoad;

  const loadOlder = useCallback((): Promise<boolean> => {
    chainPagesRef.current = 0; // триггер извне — новая цепочка
    return startLoad();
  }, [startLoad]);
  loadOlderRef.current = loadOlder;

  useEffect(
    () => () => {
      if (retryTimerRef.current !== null) clearTimeout(retryTimerRef.current);
    },
    [],
  );

  // Компенсация ТОЛЬКО преппенда (ревью #307: аппенд/патч чужого события в
  // окне полёта не должен расходывать якорь). Здесь же — продолжение цепочки,
  // но лишь после коммита СВОЕЙ страницы.
  useLayoutEffect(() => {
    const prev = prevItemsRef.current;
    const prepended = prev !== items && items[0]?.id !== prev[0]?.id;
    prevItemsRef.current = items;
    if (!prepended) return;
    const ownCommit = pendingCommitRef.current || loadingRef.current;
    pendingCommitRef.current = false;
    const anchor = anchorRef.current;
    const viewport = viewportRef.current;
    if (anchor && viewport && restoreHistoryAnchor(viewport, anchor)) {
      anchorUsedRef.current = true;
      // Полёт ещё идёт — якорь расходует его конец.
      if (!loadingRef.current) anchorRef.current = null;
    } else {
      anchorRef.current = null; // строка ушла из ленты либо вьюпорта нет
    }
    if (!ownCommit) return; // чужой преппенд — цепочку не продолжаем
    if (loadingRef.current) continueAfterFlightRef.current = true;
    else continueChainRef.current();
  }, [items, viewportRef]);

  useEffect(() => {
    const sentinel = sentinelRef.current;
    const root = viewportRef.current;
    if (!enabled || !sentinel || !root || !hasMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void loadOlder();
      },
      // Предзапрос за пол-экрана до упора в потолок (модель Telegram).
      { root, rootMargin: `${HISTORY_TRIGGER_PX}px 0px 0px 0px` },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [enabled, hasMore, loadOlder, viewportRef]);

  const topSentinel = (
    <div
      ref={sentinelRef}
      className="flex h-5 shrink-0 items-center justify-center"
      aria-hidden={!loadingOlder && hasMore}
    >
      {loadingOlder ? (
        <>
          <Loader2 className="text-muted-foreground size-3.5 animate-spin" aria-hidden />
          <span className="text-muted-foreground ml-1.5 text-[11px] leading-4">
            {ui.chat.historyLoading}
          </span>
        </>
      ) : !hasMore ? (
        <span className="text-muted-foreground text-[11px] leading-4">{ui.chat.historyStart}</span>
      ) : null}
    </div>
  );

  return { loadingOlder, topSentinel, loadOlder };
}
