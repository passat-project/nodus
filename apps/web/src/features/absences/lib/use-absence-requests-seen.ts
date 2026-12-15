import { useCallback, useEffect, useRef } from 'react';

import { isUserActive, subscribeAttention } from '../../../shared/attention/attention-store.js';

/** Время выдержки строки во вьюпорте до пометки «прочитано» (В3, #1485). */
export const ABSENCE_SEEN_DWELL_MS = 700;
/** Минимальное время просмотра строки, чтобы успеть отправить её при закрытии окна. */
export const ABSENCE_SEEN_FLUSH_MIN_MS = 250;
/** Окно склейки нескольких созревших строк в один POST-батч. */
export const ABSENCE_SEEN_BATCH_MS = 250;
/** Максимум ID в одном запросе `POST /absences/requests/seen` (контракт `.max(100)`). */
export const ABSENCE_SEEN_MAX_BATCH = 100;
/** Максимум повторных попыток авто-прочтения одного ID за открытие окна (защита от цикла при 500/429). */
export const ABSENCE_SEEN_MAX_RETRIES = 2;

export interface UseAbsenceRequestsSeenOptions {
  /** Включено только на вкладке «Мои», пока диалог открыт. */
  enabled: boolean;
  /** Контейнер прокрутки (root для `IntersectionObserver`). */
  scrollRoot: HTMLElement | null;
  /** Набор ID непрочитанных строк (обновляется при смене фильтров / догрузке). */
  unreadIds: ReadonlySet<string>;
  /** Колбэк отправки батча просмотренных ID на сервер. */
  onMarkSeen: (ids: string[]) => void;
}

/**
 * Авто-прочтение строк вкладки «Мои» в окне «Заявки» (В3, Р11, #1485):
 * - один `IntersectionObserver({ root: scrollRoot, threshold: 0.5 })`;
 * - для каждой видимой непрочитанной строки запускается dwell-таймер 700 мс
 *   только при активном пользователе (`isUserActive()`);
 * - уход строки из вьюпорта раньше 700 мс отменяет её таймер;
 * - созревшие ID склеиваются в батч (250 мс) и уходят одним запросом;
 * - при закрытии окна / размонтировании строки с выдержкой ≥ 250 мс и накопленный
 *   батч досылаются немедленно (flush), чтобы быстрое открытие-закрытие погасило увиденное.
 */
export function useAbsenceRequestsSeen({
  enabled,
  scrollRoot,
  unreadIds,
  onMarkSeen,
}: UseAbsenceRequestsSeenOptions) {
  const onMarkSeenRef = useRef(onMarkSeen);
  onMarkSeenRef.current = onMarkSeen;
  const unreadRef = useRef(unreadIds);
  unreadRef.current = unreadIds;

  /** DOM-элементы строк по `absence.id` для регистрации в `IntersectionObserver`. */
  const elementsRef = useRef(new Map<string, HTMLElement>());
  /** Строки, пересекающие вьюпорт ≥ 50% прямо сейчас. */
  const visibleIdsRef = useRef(new Set<string>());
  /** Активные dwell-таймеры и момент старта показа строки (для flush при закрытии). */
  const timersRef = useRef(
    new Map<string, { timer: ReturnType<typeof setTimeout>; startedAt: number }>(),
  );
  /** Уже отправленные (или стоящие в очереди) ID, чтобы не дублировать запросы. */
  const sentIdsRef = useRef(new Set<string>());
  /** Число неудачных попыток отправки по ID за открытие окна (стоп-кран бесконечных ретраев). */
  const failedAttemptsRef = useRef(new Map<string, number>());
  /** Буфер созревших ID до батч-отправки. */
  const batchRef = useRef(new Set<string>());
  /** Стабильные ref-колбэки по `absence.id`, чтобы React не переподписывал строки на каждом рендере. */
  const refCallbacksRef = useRef(new Map<string, (node: HTMLElement | null) => void>());
  const batchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const observerRef = useRef<IntersectionObserver | null>(null);

  const flushBatch = useCallback(() => {
    if (batchTimerRef.current !== null) {
      clearTimeout(batchTimerRef.current);
      batchTimerRef.current = null;
    }
    if (batchRef.current.size === 0) return;
    const ids = [...batchRef.current];
    batchRef.current.clear();
    // Режем на чанки ≤ 100 ID согласно контракту `markAbsenceRequestsSeenBodySchema`.
    for (let i = 0; i < ids.length; i += ABSENCE_SEEN_MAX_BATCH) {
      onMarkSeenRef.current(ids.slice(i, i + ABSENCE_SEEN_MAX_BATCH));
    }
  }, []);

  const enqueueSeen = useCallback(
    (id: string) => {
      if (sentIdsRef.current.has(id)) return;
      sentIdsRef.current.add(id);
      batchRef.current.add(id);
      if (batchTimerRef.current === null) {
        batchTimerRef.current = setTimeout(flushBatch, ABSENCE_SEEN_BATCH_MS);
      }
    },
    [flushBatch],
  );

  const clearDwell = useCallback((id: string) => {
    const entry = timersRef.current.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    timersRef.current.delete(id);
  }, []);

  const scheduleVisible = useCallback(() => {
    if (!isUserActive()) {
      for (const id of [...timersRef.current.keys()]) clearDwell(id);
      return;
    }
    const now = Date.now();
    for (const id of visibleIdsRef.current) {
      if (!unreadRef.current.has(id) || sentIdsRef.current.has(id) || timersRef.current.has(id)) {
        continue;
      }
      const timer = setTimeout(() => {
        timersRef.current.delete(id);
        if (visibleIdsRef.current.has(id) && isUserActive() && unreadRef.current.has(id)) {
          enqueueSeen(id);
        }
      }, ABSENCE_SEEN_DWELL_MS);
      timersRef.current.set(id, { timer, startedAt: now });
    }
  }, [clearDwell, enqueueSeen]);

  /**
   * Сбросить ID из списка отправленных при ошибке сети с жёстким лимитом повторов
   * (не чаще `ABSENCE_SEEN_MAX_RETRIES` за сессию окна, без мгновенного цикла запросов).
   */
  const unmarkFailed = useCallback((ids: readonly string[]) => {
    for (const id of ids) {
      const attempts = (failedAttemptsRef.current.get(id) ?? 0) + 1;
      failedAttemptsRef.current.set(id, attempts);
      if (attempts < ABSENCE_SEEN_MAX_RETRIES) {
        sentIdsRef.current.delete(id);
      }
    }
  }, []);

  /** Регистрация стабильного ref-колбэка строки списка (кэшируется по `id`). */
  const registerRow = useCallback(
    (id: string) => {
      const cached = refCallbacksRef.current.get(id);
      if (cached) return cached;
      const callback = (node: HTMLElement | null) => {
        const prev = elementsRef.current.get(id);
        if (prev && prev !== node) {
          observerRef.current?.unobserve(prev);
          visibleIdsRef.current.delete(id);
          // При размонтировании строки (например, закрытии диалога — React сбрасывает refs
          // ДО cleanup эффекта) ставим ID в очередь, если строка пробыла на экране ≥ 250 мс.
          const entry = timersRef.current.get(id);
          if (entry) {
            clearTimeout(entry.timer);
            timersRef.current.delete(id);
            if (
              node === null &&
              Date.now() - entry.startedAt >= ABSENCE_SEEN_FLUSH_MIN_MS &&
              unreadRef.current.has(id)
            ) {
              enqueueSeen(id);
            }
          }
        }
        if (node) {
          node.dataset.seenRowId = id;
          elementsRef.current.set(id, node);
          observerRef.current?.observe(node);
        } else {
          elementsRef.current.delete(id);
        }
      };
      refCallbacksRef.current.set(id, callback);
      return callback;
    },
    [enqueueSeen],
  );

  useEffect(() => {
    if (!enabled) {
      sentIdsRef.current.clear();
      failedAttemptsRef.current.clear();
      refCallbacksRef.current.clear();
      return;
    }
    if (typeof IntersectionObserver === 'undefined') return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const id = (entry.target as HTMLElement).dataset.seenRowId;
          if (!id) continue;
          if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
            visibleIdsRef.current.add(id);
          } else {
            visibleIdsRef.current.delete(id);
            clearDwell(id);
          }
        }
        scheduleVisible();
      },
      { root: scrollRoot, threshold: 0.5 },
    );
    observerRef.current = observer;

    for (const node of elementsRef.current.values()) {
      observer.observe(node);
    }

    const unsubscribe = subscribeAttention(() => {
      scheduleVisible();
    });

    const timers = timersRef.current;
    const visibleIds = visibleIdsRef.current;
    const sentIds = sentIdsRef.current;
    const batch = batchRef.current;

    return () => {
      unsubscribe();
      observer.disconnect();
      observerRef.current = null;
      const now = Date.now();
      for (const [id, entry] of [...timers.entries()]) {
        clearTimeout(entry.timer);
        if (
          now - entry.startedAt >= ABSENCE_SEEN_FLUSH_MIN_MS &&
          unreadRef.current.has(id) &&
          !sentIds.has(id)
        ) {
          sentIds.add(id);
          batch.add(id);
        }
      }
      timers.clear();
      visibleIds.clear();
      flushBatch();
    };
  }, [enabled, scrollRoot, clearDwell, flushBatch, scheduleVisible]);

  // Перезапускаем планировщик, когда обновился набор `unreadIds` (например, догрузилась страница).
  useEffect(() => {
    if (!enabled) return;
    scheduleVisible();
  }, [enabled, unreadIds, scheduleVisible]);

  return { registerRow, unmarkFailed };
}
