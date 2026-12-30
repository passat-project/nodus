/* eslint-disable nodus-internal/max-lines-warn -- хук квитанций прочтения ленты/тредов с защитой фокуса и сбросом счётчика задач (#770, #2028) */
import { useEffect, useRef, type RefObject } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type {
  ChatMessage,
  ConversationUnreadAnchors,
  ReadConversationResult,
} from '@nodus/contracts';

import { api } from '../api-client.js';
import {
  isPushImmediateReadActive,
  isPushTargetMismatch,
  isUserActive,
  subscribeAttention,
} from '../attention/attention-store.js';
import { useModalLayerCovered } from '../attention/modal-layers.js';
import { useSurfaceVisible } from '../lib/surface-visibility.js';
import { isDomainMocked } from '../api/api-mock-config.js';
import { invalidateNow } from '../api/task-invalidate.js';
import { syncOwnRead } from '../socket/read-sync.js';
import {
  invalidateTaskUnreadViewsNow,
  patchTaskUnreadInCache,
} from '../tasks/task-unread-cache.js';
import { resetLocalTypingThrottle, subscribeLocalTyping } from '../socket/typing-emitter.js';
import { wsDebugLog } from '../socket/ws-debug.js';
import { cachedConversation } from './chat-queries.js';
import { chatKeys } from './chat-keys.js';
import { subscribeFeedAppendEnd } from './feed-enter-motion.js';
import { applyReadReceipt } from './read-receipt-cache.js';
import {
  createReadReceiptScheduler,
  isPermanentReadError,
  type ReadReceiptScheduler,
} from './viewport-read-scheduler.js';

/**
 * Квитанции просмотров (#102, #1127, #1516): строка просмотрена ⇔ её нижний
 * край в видимом ненулевом вьюпорте при активном внимании.
 */

type SeqSource = Pick<ChatMessage, 'id' | 'seq'>;

/** Допуск «нижний край виден» (px): субпиксельное округление и тень строк. */
export const SEEN_TOLERANCE_PX = 4;

/** Чистая геометрия просмотренности: max seq строк с ненулевыми габаритами выше сгиба (#1516). */
export function maxSeenSeq(
  rows: readonly { seq: number; bottom: number; width?: number; height?: number }[],
  foldBottom: number,
  tolerance = SEEN_TOLERANCE_PX,
): number | null {
  let max: number | null = null;
  for (const row of rows) {
    if (row.seq <= 0) continue;
    if ((row.width ?? 1) <= 0 || (row.height ?? 1) <= 0) continue;
    if (row.bottom <= foldBottom + tolerance && (max === null || row.seq > max)) {
      max = row.seq;
    }
  }
  return max;
}

function useReadReceiptScheduler(
  conversationId: string,
  threadRootId: string | null,
  surfaceVisible: boolean,
  covered: boolean,
  enabled: boolean,
): RefObject<ReadReceiptScheduler | null> {
  const queryClient = useQueryClient();
  const schedulerRef = useRef<ReadReceiptScheduler | null>(null);
  // Сохраняем подтверждённый `ackedSeq` между пересозданиями планировщика в `<Activity>`
  // (убирает холостой `POST /read` при возврате на уже прочитанную вкладку, Р8 #1992).
  const ackedSeqRef = useRef<{ scope: string; seq: number }>({ scope: '', seq: 0 });
  const surfaceVisibleRef = useRef(surfaceVisible);
  surfaceVisibleRef.current = surfaceVisible;
  const coveredRef = useRef(covered);
  coveredRef.current = covered;

  useEffect(() => {
    // Выключенное наблюдение (readOnly, якорение, пустой id) — не плодим
    // подписки и не держим незакрытые ретраи (#1516).
    if (!enabled || !conversationId) {
      schedulerRef.current = null;
      return;
    }
    const scopeKey = `${conversationId}:${threadRootId ?? ''}`;
    if (ackedSeqRef.current.scope !== scopeKey) {
      ackedSeqRef.current = { scope: scopeKey, seq: 0 };
    }
    const pushTarget = { conversationId, threadRootId };
    const scheduler = createReadReceiptScheduler({
      initialAckedSeq: ackedSeqRef.current.seq,
      onAcked: (seq) => {
        if (ackedSeqRef.current.scope === scopeKey && seq > ackedSeqRef.current.seq) {
          ackedSeqRef.current.seq = seq;
        }
      },
      // Право ставить «прочитано» (#770, #1516, #1844): окно на виду + не «Отошёл» +
      // осмысленный ввод за 60 с + поверхность не накрыта и не перекрыта модалкой +
      // не идёт переход по десктоп-попапу в другую беседу/тред.
      canRead: () =>
        isUserActive() &&
        !isPushTargetMismatch(conversationId, threadRootId) &&
        surfaceVisibleRef.current &&
        !coveredRef.current,
      // Догон правок (#880): есть непрочитанное — квитанция на том же seq
      // гасит правку (edited_at > last_read_at). Кэш списка — источник счётчика.
      unread: () => cachedConversation(queryClient, conversationId)?.unreadCount ?? null,
      send: (upToSeq, done) => {
        void api<ReadConversationResult>(`/chat/conversations/${conversationId}/read`, {
          method: 'POST',
          body: { upToSeq, ...(threadRootId ? { threadRootId } : {}) },
        })
          // Число непрочитанного — из ответа сервера, в кэш — до подтверждения:
          // планировщик запоминает остаток для догона правок. Также гасим
          // висящие попапы/тосты до прочитанного seq (#1460).
          .then((receipt) => {
            const cachedConv = cachedConversation(queryClient, conversationId);
            const convType = cachedConv?.type;
            const isChannelThread =
              Boolean(threadRootId) && (!convType || convType === 'project_channel');
            // Не двигаем общий watermark всей беседы по квитанции треда канала или при холодном кэше (#1677).
            if (!isChannelThread) {
              const readAtMs = receipt.readAt ? Date.parse(receipt.readAt) : undefined;
              syncOwnRead(
                conversationId,
                receipt.upToSeq,
                readAtMs !== undefined && !Number.isNaN(readAtMs) ? readAtMs : undefined,
              );
            }
            if (cachedConv?.task?.id) {
              const b = receipt.unread;
              const remaining = b ? b.urgent + b.important + b.normal : 0;
              patchTaskUnreadInCache(
                queryClient,
                cachedConv.task.id,
                () => remaining,
                undefined,
                b ? { set: b } : undefined,
              );
              if (remaining === 0) {
                invalidateTaskUnreadViewsNow(queryClient);
              }
            }
            const hadMentionsBefore =
              (cachedConv?.unreadMentionsCount ?? 0) > 0 ||
              (queryClient.getQueryData<ConversationUnreadAnchors>(
                chatKeys.unreadAnchors(conversationId),
              )?.mentions.length ?? 0) > 0;
            const hasMentionsAfter = (receipt.unreadMentionsCount ?? 0) > 0;
            return applyReadReceipt(queryClient, conversationId, receipt, { threadRootId }).then(
              () => ({ hadMentionsBefore, hasMentionsAfter }),
            );
          })
          .then(({ hadMentionsBefore, hasMentionsAfter }) => {
            // Квитанция прочтения инвалидирует очередь якорей только при наличии упоминаний
            // и через `invalidateNow`, чтобы погасить собственное WS-эхо (perf #1845).
            if (hadMentionsBefore || hasMentionsAfter) {
              void invalidateNow(queryClient, chatKeys.unreadAnchors(conversationId));
            }
            if (threadRootId) {
              // Точка «есть новые» на посте и бейдж в панели «Обсуждения» гасятся квитанцией треда (#1955).
              void queryClient.invalidateQueries({
                queryKey: chatKeys.threadStates(conversationId),
              });
              void invalidateNow(queryClient, chatKeys.channelThreads(conversationId));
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
          .catch((err: unknown) => done(isPermanentReadError(err) ? 'abort' : false));
      },
    });
    schedulerRef.current = scheduler;

    // Модель внимания (#770, #1516, #1844): при обычной потере внимания сбрасываем
    // невыдержанный pending без отправки; если же пользователь только что перешёл
    // по пуш-уведомлению и уже увидел сообщение на экране, досылаем квитанцию перед уходом.
    const unsubAttention = subscribeAttention(() => {
      if (isPushTargetMismatch(conversationId, threadRootId)) {
        scheduler.cancelPending();
        return;
      }
      if (!isUserActive() || !surfaceVisibleRef.current || coveredRef.current) {
        if (isPushImmediateReadActive(pushTarget)) {
          scheduler.flush({ forceDwell: true });
        } else {
          scheduler.cancelPending();
        }
      }
    });

    return () => {
      unsubAttention();
      // Смена беседы/треда: если уходим из-за клика по попапу ДРУГОЙ беседы — не досылаем чужое,
      // иначе при активном внимании (или сразу после перехода по пушу в эту беседу) досылаем.
      if (isPushTargetMismatch(conversationId, threadRootId)) {
        scheduler.cancelPending();
      } else {
        scheduler.flush(isPushImmediateReadActive(pushTarget) ? { forceDwell: true } : undefined);
      }
      scheduler.dispose();
      schedulerRef.current = null;
    };
  }, [conversationId, threadRootId, enabled, queryClient]);

  // Поверхность накрыли (карточка сверху, dormant, неактивная вкладка) или
  // открылся модальный слой (#809, #1516) — сбрасываем невыдержанное без отправки.
  useEffect(() => {
    if (!surfaceVisible || covered) schedulerRef.current?.cancelPending();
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
 * Модель внимания (#770, #1516): наблюдение работает только на видимой
 * поверхности с ненулевыми габаритами; возврат активности (клик/колесо/клавиша)
 * пересчитывает геометрию, потеря — отменяет невыдержанный `pending`.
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
    /** Выключить отправку квитанций `POST /read` (режим `readOnly`, якорение #1516). */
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
  const schedulerRef = useReadReceiptScheduler(
    conversationId,
    threadRootId,
    surfaceVisible,
    covered,
    enabled,
  );
  // #1880: отслеживаем снятие модального слоя (например, закрытие `AttachSendDialog`)
  // и появление нового сообщения в открытой беседе (сброс 750-мс троттла `emitTyping`).
  // Отдельный ref `pendingUncoverReadRef` переживает StrictMode и быстрые ререндеры `rows`
  // в 16-мс окне до срабатывания `requestAnimationFrame` (снимается строго внутри rAF).
  const prevCoveredScopeRef = useRef({ conversationId, threadRootId, covered });
  const pendingUncoverReadRef = useRef(false);
  const prevMaxSeqRef = useRef({ conversationId, threadRootId, maxSeq: 0 });

  useEffect(() => {
    const prevCovered = prevCoveredScopeRef.current;
    const sameScope =
      prevCovered.conversationId === conversationId && prevCovered.threadRootId === threadRootId;
    if (!sameScope || covered) pendingUncoverReadRef.current = false;
    else if (prevCovered.covered && !covered) pendingUncoverReadRef.current = true;
    prevCoveredScopeRef.current = { conversationId, threadRootId, covered };

    let maxRowSeq = 0;
    for (const row of rows) {
      if (row.seq > maxRowSeq) maxRowSeq = row.seq;
    }
    const prevMax = prevMaxSeqRef.current;
    if (
      prevMax.conversationId === conversationId &&
      prevMax.threadRootId === threadRootId &&
      maxRowSeq > prevMax.maxSeq &&
      prevMax.maxSeq > 0
    ) {
      resetLocalTypingThrottle(conversationId, threadRootId);
    }
    prevMaxSeqRef.current = { conversationId, threadRootId, maxSeq: maxRowSeq };

    const container = containerRef.current;
    const scheduler = schedulerRef.current;
    if (!enabled || !conversationId || !container || !scheduler || !surfaceVisible || covered)
      return;
    if (typeof IntersectionObserver === 'undefined') return;
    const elSeq = new Map<Element, number>();
    const visibleEls = new Set<Element>();

    const pushTarget = { conversationId, threadRootId };
    /** Решение по живой геометрии: низ каждой пересекающейся строки против сгиба (#1516, #1638).
     *  `scanAll` обходит все смонтированные строки (fallback, конец FLIP-анимации, ввод в композер). */
    const recompute = (scanAll = false, immediate = false): void => {
      if (!isUserActive() || isPushTargetMismatch(conversationId, threadRootId)) return;
      const containerRect = container.getBoundingClientRect();
      if (containerRect.width <= 0 || containerRect.height <= 0) return;
      const foldBottom = containerRect.bottom;
      const candidates: { seq: number; bottom: number; width: number; height: number }[] = [];
      const targets = scanAll || visibleEls.size === 0 ? elSeq.keys() : visibleEls;
      for (const el of targets) {
        const seq = elSeq.get(el);
        if (seq === undefined) continue;
        const rect = el.getBoundingClientRect();
        candidates.push({ seq, bottom: rect.bottom, width: rect.width, height: rect.height });
      }
      const max = maxSeenSeq(candidates, foldBottom);
      wsDebugLog('viewport-read observe:', conversationId, 'maxSeq:', max);
      scheduler.observe(max, immediate ? { immediate: true } : undefined);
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
      if (row.seq <= 0) continue;
      const el = container.querySelector(`[data-message-id="${CSS.escape(row.id)}"]`);
      if (el) {
        elSeq.set(el, row.seq);
        observer.observe(el);
      }
    }
    // Первичная квитанция (#254 зомби-бейдж, #1638, #1844, #1880): после клика по пушу
    // или сразу после закрытия модалки (`AttachSendDialog`) поверх этой же беседы
    // прочитываем видимые сообщения немедленно (без 350+500 мс ожидания), чтобы сразу
    // погасить висящие десктоп-попапы; иначе — через 350 мс.
    let pushFrame = 0;
    const immediateOnMount =
      isPushImmediateReadActive(pushTarget) || (pendingUncoverReadRef.current && isUserActive());
    if (immediateOnMount) {
      pushFrame = requestAnimationFrame(() => {
        pushFrame = 0;
        pendingUncoverReadRef.current = false;
        recompute(true, true);
      });
    }
    const initial = setTimeout(() => recompute(true, isPushImmediateReadActive(pushTarget)), 350);
    const unsubAppend = subscribeFeedAppendEnd(container, () =>
      recompute(true, isPushImmediateReadActive(pushTarget)),
    );
    // Набор ответа в композере беседы/треда — осознанное действие: сразу шлём квитанцию (#1638).
    const unsubTyping = subscribeLocalTyping((cid, rootId) => {
      if (cid === conversationId && rootId === threadRootId) recompute(true, true);
    });
    const unsubAttention = subscribeAttention(() => {
      if (isUserActive() && !isPushTargetMismatch(conversationId, threadRootId)) {
        recompute(true, isPushImmediateReadActive(pushTarget));
      }
    });
    return () => {
      if (pushFrame !== 0) cancelAnimationFrame(pushFrame);
      clearTimeout(initial);
      unsubAppend();
      unsubTyping();
      unsubAttention();
      container.removeEventListener('scroll', onScroll);
      if (scrollFrame !== 0) cancelAnimationFrame(scrollFrame);
      observer.disconnect();
    };
  }, [
    conversationId,
    threadRootId,
    rows,
    containerRef,
    observeKey,
    schedulerRef,
    surfaceVisible,
    covered,
    enabled,
  ]);
}
