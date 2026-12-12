import { useEffect, useRef, type RefObject } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { ChatMessage, ReadConversationResult } from '@nodus/contracts';

import { api } from '../api-client.js';
import { isUserActive, subscribeAttention } from '../attention/attention-store.js';
import { useModalLayerCovered } from '../attention/modal-layers.js';
import { useSurfaceVisible } from '../lib/surface-visibility.js';
import { isDomainMocked } from '../api/api-mock-config.js';
import { syncOwnRead } from '../socket/read-sync.js';
import { wsDebugLog } from '../socket/ws-debug.js';
import { cachedConversation } from './chat-queries.js';
import { chatKeys } from './chat-keys.js';
import { applyReadReceipt } from './read-receipt-cache.js';
import {
  createReadReceiptScheduler,
  type ReadReceiptScheduler,
} from './viewport-read-scheduler.js';

/**
 * Квитанции просмотров (#102 раунд 2; раунд 3 — ЧЕСТНАЯ ВИДИМОСТЬ): строка
 * просмотрена ⇔ её НИЖНИЙ КРАЙ в вьюпорте (виден верх пузыря — «отправлено»,
 * не «просмотрено»; IO threshold:0 считал пересечение любого пикселя).
 * ЕДИНЫЙ механизм для трёх лент — IntersectionObserver с root=скроллер по
 * строкам `[data-message-id]` держит КОЛИЧЕСТВО пересекающихся, а решение
 * «нижний край виден» принимается по актуальной геометрии: в колбэке IO и на
 * скролле контейнера (passive, rAF-троттл) — IO не перефирашивает entries
 * частично видимых строк при прокрутке внутри порога.
 *
 * Квитанция двигает watermark БЕСЕДЫ («увидел где угодно = просмотрено»);
 * threadRootId — квитанция ИЗ ТРЕДА: дополнительно гасит точку «есть новые»
 * на посте (watermark трэда наблюдателя, раунд 3). Ответ сервера — точный
 * остаток непрочитанного (#1127): клиент применяет его к кэшу
 * (`read-receipt-cache.ts`), число не угадывает; отказ возвращается по паузе
 * (`viewport-read-scheduler.ts`).
 */

type SeqSource = Pick<ChatMessage, 'id' | 'seq'>;

/** Допуск «нижний край виден» (px): субпиксельное округление и тень строк. */
export const SEEN_TOLERANCE_PX = 4;

/** Чистая геометрия просмотренности: max seq строк, чей низ выше сгиба.
 *  Unit-тестируется без DOM (мок-кандидаты с координатами). */
export function maxSeenSeq(
  rows: readonly { seq: number; bottom: number }[],
  foldBottom: number,
  tolerance = SEEN_TOLERANCE_PX,
): number | null {
  let max: number | null = null;
  for (const row of rows) {
    if (row.bottom <= foldBottom + tolerance && (max === null || row.seq > max)) {
      max = row.seq;
    }
  }
  return max;
}

function useReadReceiptScheduler(
  conversationId: string,
  threadRootIdRef: RefObject<string | null>,
  surfaceVisible: boolean,
  covered: boolean,
): RefObject<ReadReceiptScheduler | null> {
  const queryClient = useQueryClient();
  const schedulerRef = useRef<ReadReceiptScheduler | null>(null);
  const surfaceVisibleRef = useRef(surfaceVisible);
  surfaceVisibleRef.current = surfaceVisible;
  const coveredRef = useRef(covered);
  coveredRef.current = covered;

  useEffect(() => {
    const scheduler = createReadReceiptScheduler({
      // Право ставить «прочитано» (#770): окно на виду + ввод за 30 с +
      // поверхность не накрыта и не перекрыта модальным слоем (#809).
      canRead: () => isUserActive() && surfaceVisibleRef.current && !coveredRef.current,
      // Догон правок (#880): есть непрочитанное — квитанция на том же seq
      // гасит правку (edited_at > last_read_at). Кэш списка — источник счётчика.
      unread: () => cachedConversation(queryClient, conversationId)?.unreadCount ?? null,
      send: (upToSeq, done) => {
        const threadRootId = threadRootIdRef.current;
        void api<ReadConversationResult>(`/chat/conversations/${conversationId}/read`, {
          method: 'POST',
          body: { upToSeq, ...(threadRootId ? { threadRootId } : {}) },
        })
          // Число непрочитанного — из ответа сервера, в кэш — до подтверждения:
          // планировщик запоминает остаток для догона правок. Также гасим
          // висящие попапы/тосты до прочитанного seq (#1460: если пользователь
          // прокрутил открытый чат вниз и дочитал сообщения, пришедшие пока он был наверху).
          .then((receipt) => {
            syncOwnRead(conversationId, receipt.upToSeq);
            return applyReadReceipt(queryClient, conversationId, receipt);
          })
          .then(() => {
            if (threadRootId) {
              // Точка «есть новые» на посте гасится квитанцией трэда.
              void queryClient.invalidateQueries({
                queryKey: chatKeys.threadStates(conversationId),
              });
            }
            if (isDomainMocked('chat')) {
              // МОК-симуляция собеседника (аудит #45): в моках нет WS/поллинга —
              // «просматривает» то же видимое чуть позже, отложенный рефеч
              // переключает галочки (бывший таймер отправки, #102 р.2).
              window.setTimeout(() => {
                void queryClient.invalidateQueries({
                  queryKey: chatKeys.messages(conversationId),
                });
              }, 2500);
            }
            done(true);
          })
          .catch(() => done(false)); // отказ вернётся по паузе (планировщик)
      },
    });
    schedulerRef.current = scheduler;

    // Модель внимания (#770): потеря внимания (blur, трей, бездействие 30 с,
    // сворачивание оболочки) — зафиксировать увиденное ДО ухода; возврат —
    // пересчитает наблюдатель (подписка в useFeedViewportRead).
    const unsubAttention = subscribeAttention(() => {
      if (!isUserActive() || !surfaceVisibleRef.current || coveredRef.current) scheduler.flush();
    });

    return () => {
      unsubAttention();
      scheduler.flush(); // смена беседы: хвост ниже вьюпорта не прочитан
      scheduler.dispose();
      schedulerRef.current = null;
    };
  }, [conversationId, queryClient, threadRootIdRef]);

  // Поверхность накрыли (карточка сверху, dormant) или открылся модальный
  // слой (#809) — увиденное фиксируем сразу, дальше не читаем.
  useEffect(() => {
    if (!surfaceVisible || covered) schedulerRef.current?.flush();
  }, [surfaceVisible, covered]);

  return schedulerRef;
}

/**
 * Наблюдение видимости строк ленты: IO с root=скроллер держит множество
 * пересекающихся строк; решение «нижний край виден» — по живой геометрии
 * (getBoundingClientRect) в колбэке IO и на скролле. Перерисовок НЕТ —
 * чистый императив в эффекте; при смене данных (рефетч) наблюдение
 * перевешивается (IO заново даёт начальные пересечения).
 *
 * Модель внимания (#770): наблюдение работает только на видимой поверхности;
 * возврат внимания (фокус/ввод) — пересчёт, потеря — фиксация увиденного
 * (flush в useReadReceiptScheduler). В фоне observe ничего не копит.
 * Модальный слой (#809) для ленты — то же, что накрытая поверхность:
 * закрытие слоя перевешивает наблюдение и дочитывает видимое.
 */
export function useFeedViewportRead(
  conversationId: string,
  containerRef: RefObject<HTMLElement | null>,
  rows: readonly SeqSource[],
  options?: {
    /** Квитанция ИЗ ТРЕДА: дополнительно гасит точку «есть новые» на посте. */
    threadRootId?: string | null;
    /** Низ строки виден — сообщить водяной знак ленты для границы плашки
     *  непрочитанных (#845). Зовётся только при реальном внимании. */
    onSeen?: (maxSeq: number) => void;
    /** Смена окна строк (use-feed-window, #1134): строки перемонтированы —
     *  наблюдение начинается заново, иначе вошедшие в окно ряды не дают квитанций. */
    observeKey?: string;
    /** Выключить отправку квитанций `POST /read` (режим `readOnly`, #456). */
    enabled?: boolean;
  },
): void {
  const threadRootId = options?.threadRootId ?? null;
  const observeKey = options?.observeKey ?? '';
  const enabled = options?.enabled ?? true;
  const onSeenRef = useRef(options?.onSeen);
  onSeenRef.current = options?.onSeen;
  const surfaceVisible = useSurfaceVisible();
  const covered = useModalLayerCovered();
  const threadRootIdRef = useRef<string | null>(threadRootId ?? null);
  threadRootIdRef.current = threadRootId ?? null;
  const schedulerRef = useReadReceiptScheduler(
    conversationId,
    threadRootIdRef,
    surfaceVisible,
    covered,
  );

  useEffect(() => {
    const container = containerRef.current;
    const scheduler = schedulerRef.current;
    if (!enabled || !container || !scheduler || !surfaceVisible || covered) return;
    if (typeof IntersectionObserver === 'undefined') return;
    const elSeq = new Map<Element, number>();
    const visibleEls = new Set<Element>();

    /** Решение по живой геометрии: низ каждой пересекающейся строки против
     *  сгиба вьюпорта. */
    const recompute = (): void => {
      const foldBottom = container.getBoundingClientRect().bottom;
      const candidates: { seq: number; bottom: number }[] = [];
      for (const el of visibleEls) {
        const seq = elSeq.get(el);
        if (seq !== undefined) candidates.push({ seq, bottom: el.getBoundingClientRect().bottom });
      }
      const max = maxSeenSeq(candidates, foldBottom);
      wsDebugLog('viewport-read observe:', conversationId, 'maxSeq:', max);
      scheduler.observe(max);
      // Локальный знак для границы непрочитанных (#845): тот же «видел до»,
      // что уходит квитанцией, — только по вниманию (в фоне не копим).
      if (max !== null && isUserActive()) onSeenRef.current?.(max);
    };

    // Скролл внутри порога не перефирашивает entries частично видимых строк —
    // пересчитываем геометрию и на скролле (passive, rAF-троттл).
    let scrollFrame = 0;
    const onScroll = (): void => {
      if (scrollFrame !== 0) return;
      scrollFrame = requestAnimationFrame(() => {
        scrollFrame = 0;
        recompute();
      });
    };
    container.addEventListener('scroll', onScroll, { passive: true });

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) visibleEls.add(entry.target);
          else visibleEls.delete(entry.target);
        }
        recompute();
      },
      { root: container, threshold: 0 },
    );
    for (const row of rows) {
      const el = container.querySelector(`[data-message-id="${CSS.escape(row.id)}"]`);
      if (el) {
        elSeq.set(el, row.seq);
        observer.observe(el);
      }
    }
    // Первичная квитанция при открытии беседы (#254 зомби-бейдж): IO на
    // старте ленты может не дать entries (монтаж при неактивном рендере
    // оболочки) — считаем геометрию видимости напрямую, не дожидаясь.
    const initial = setTimeout(recompute, 350);
    // Возврат внимания (фокус/первый ввод после простоя) — «вернулся и
    // смотрю»: дочитываем видимое сразу, не дожидаясь следующего IO.
    const unsubAttention = subscribeAttention(() => {
      if (isUserActive()) recompute();
    });
    return () => {
      clearTimeout(initial);
      unsubAttention();
      container.removeEventListener('scroll', onScroll);
      if (scrollFrame !== 0) cancelAnimationFrame(scrollFrame);
      observer.disconnect();
    };
  }, [
    conversationId,
    rows,
    containerRef,
    observeKey,
    schedulerRef,
    surfaceVisible,
    covered,
    enabled,
  ]);
}
