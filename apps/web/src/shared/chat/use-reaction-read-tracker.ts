import { useEffect, useRef, type RefObject } from 'react';
import type { UnreadReactionAnchor } from '@nodus/contracts';

import { isUserActive, subscribeAttention } from '../attention/attention-store.js';
import { useModalLayerCovered } from '../attention/modal-layers.js';
import { useSurfaceVisible } from '../lib/surface-visibility.js';

/** Задержка подтверждения просмотра реакции в вьюпорте (мс), чтобы быстрый пролёт скроллом её не гасил. */
const REACTION_SEEN_DWELL_MS = 350;
/** Пауза перед повтором после сетевой ошибки `POST /reactions/read` (защита от бесконечного цикла). */
const REACTION_ERROR_BACKOFF_MS = 5_000;
/** Максимальный размер пачки `messageIds` в одном запросе (контракт `readReactionsBodySchema`). */
const MAX_REACTION_READ_BATCH = 100;

/**
 * Автогашение непросмотренных реакций при реальном появлении сообщения в видимом
 * вьюпорте (аналог `HistoryWidget::maybeMarkReactionsRead` в Telegram Desktop, #1845):
 * простое открытие чата внизу ленты НЕ гасит реакцию на старом сообщении выше сгиба;
 * реакция гасится только когда её строка попала в видимую область при активном внимании.
 * Сканирует DOM за один проход (`querySelectorAll('[data-message-id]')`) и защищён
 * от ретрай-шторма при сетевых ошибках (`inFlight` + 5с backoff).
 */
export function useReactionReadTracker({
  viewportRef,
  anchors,
  threadRootId = null,
  enabled,
  onSeen,
}: {
  viewportRef: RefObject<HTMLElement | null>;
  anchors: readonly UnreadReactionAnchor[];
  threadRootId?: string | null;
  enabled: boolean;
  onSeen: (messageIds: string[]) => Promise<unknown> | void;
}): void {
  const surfaceVisible = useSurfaceVisible();
  const covered = useModalLayerCovered();
  const onSeenRef = useRef(onSeen);
  onSeenRef.current = onSeen;
  const surfaceVisibleRef = useRef(surfaceVisible);
  surfaceVisibleRef.current = surfaceVisible;
  const coveredRef = useRef(covered);
  coveredRef.current = covered;
  /** Идентификаторы, уже отправленные и подтверждённые (либо в полёте). */
  const sentIdsRef = useRef(new Set<string>());
  /** Идентификаторы, по которым прямо сейчас летит мутация (не снимаем при оптимистичном onMutate). */
  const inFlightIdsRef = useRef(new Set<string>());
  /** Идентификаторы, исчезнувшие из `anchors` (например, в onMutate) пока мутация была в полёте. */
  const leftWhileInFlightRef = useRef(new Set<string>());
  /** Cooldown-таймстемпы после ошибки мутации, чтобы не зацикливать 500/offline каждые 350 мс. */
  const retryAfterRef = useRef(new Map<string, number>());

  const scopedIdsKey = anchors
    .filter((a) => (a.threadRootId ?? null) === threadRootId)
    .map((a) => a.messageId)
    .join(',');

  /** Актуальный набор id активных якорей в текущем скоупе (для проверки в async `.then()`). */
  const activeIdsRef = useRef(new Set<string>());
  activeIdsRef.current = new Set(scopedIdsKey ? scopedIdsKey.split(',') : []);
  /** Ссылка на актуальный `scheduleCheck` смонтированного эффекта (для пробуждения после async `.then()`). */
  const scheduleCheckRef = useRef<(() => void) | null>(null);

  // Снимаем защиту для id, которые исчезли из списка и НЕ находятся в полёте;
  // для тех, что исчезли во время полёта (onMutate), фиксируем факт ухода для очистки в `.then()`.
  useEffect(() => {
    const activeIds = activeIdsRef.current;
    for (const id of sentIdsRef.current) {
      if (!activeIds.has(id)) {
        if (inFlightIdsRef.current.has(id)) {
          leftWhileInFlightRef.current.add(id);
        } else {
          sentIdsRef.current.delete(id);
        }
      }
    }
    for (const id of retryAfterRef.current.keys()) {
      if (!activeIds.has(id)) retryAfterRef.current.delete(id);
    }
  }, [scopedIdsKey]);

  useEffect(() => {
    if (!enabled || !scopedIdsKey) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    const targetSet = new Set(scopedIdsKey.split(','));
    let timer: number | null = null;
    let raf = 0;

    const clearTimer = (): void => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };

    const canTrack = (): boolean =>
      isUserActive() && surfaceVisibleRef.current && !coveredRef.current;

    const findVisibleTargetIds = (): string[] => {
      if (!canTrack()) return [];
      const vpRect = viewport.getBoundingClientRect();
      if (vpRect.width <= 0 || vpRect.height <= 0) return [];
      const now = Date.now();
      const visible: string[] = [];
      // Единый O(D) проход по смонтированным строкам вместо M×querySelector (perf #1845).
      const rows = viewport.querySelectorAll<HTMLElement>('[data-message-id]');
      for (const el of rows) {
        const id = el.dataset.messageId;
        if (!id || !targetSet.has(id)) continue;
        if (sentIdsRef.current.has(id) || inFlightIdsRef.current.has(id)) continue;
        const retryAfter = retryAfterRef.current.get(id);
        if (retryAfter !== undefined && retryAfter > now) continue;
        const rect = el.getBoundingClientRect();
        if (rect.height <= 0 || rect.width <= 0) continue;
        // Считаем реакцию увиденной, когда нижняя половина/блок сообщения находится внутри видимой области.
        const reactionY = rect.bottom - Math.min(24, rect.height / 2);
        if (reactionY >= vpRect.top + 4 && rect.bottom <= vpRect.bottom + 8) {
          visible.push(id);
          if (visible.length >= MAX_REACTION_READ_BATCH) break;
        }
      }
      return visible;
    };

    const scheduleCheck = (): void => {
      if (raf !== 0) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        if (!canTrack()) {
          clearTimer();
          return;
        }
        const visible = findVisibleTargetIds();
        if (visible.length === 0) {
          clearTimer();
          return;
        }
        if (timer !== null) return;
        timer = window.setTimeout(() => {
          timer = null;
          const confirmed = findVisibleTargetIds();
          if (confirmed.length === 0) return;
          for (const id of confirmed) {
            sentIdsRef.current.add(id);
            inFlightIdsRef.current.add(id);
          }
          void Promise.resolve(onSeenRef.current(confirmed))
            .then(() => {
              let needRecheck = false;
              for (const id of confirmed) {
                inFlightIdsRef.current.delete(id);
                retryAfterRef.current.delete(id);
                const leftDuringFlight = leftWhileInFlightRef.current.delete(id);
                // Если якорь ушёл из списка в onMutate (или ушёл и уже вернулся новой реакцией),
                // снимаем защиту sentIdsRef, чтобы повторные реакции на то же сообщение тоже гасились.
                if (!activeIdsRef.current.has(id) || leftDuringFlight) {
                  sentIdsRef.current.delete(id);
                  if (activeIdsRef.current.has(id)) needRecheck = true;
                }
              }
              if (needRecheck) scheduleCheckRef.current?.();
            })
            .catch(() => {
              const until = Date.now() + REACTION_ERROR_BACKOFF_MS;
              for (const id of confirmed) {
                inFlightIdsRef.current.delete(id);
                leftWhileInFlightRef.current.delete(id);
                sentIdsRef.current.delete(id);
                retryAfterRef.current.set(id, until);
              }
            });
        }, REACTION_SEEN_DWELL_MS);
      });
    };

    scheduleCheckRef.current = scheduleCheck;
    scheduleCheck();
    viewport.addEventListener('scroll', scheduleCheck, { passive: true });
    const unsubAttention = subscribeAttention(scheduleCheck);
    const mutationObserver = new MutationObserver(scheduleCheck);
    mutationObserver.observe(viewport, { childList: true, subtree: true });

    return () => {
      if (scheduleCheckRef.current === scheduleCheck) scheduleCheckRef.current = null;
      clearTimer();
      if (raf !== 0) window.cancelAnimationFrame(raf);
      viewport.removeEventListener('scroll', scheduleCheck);
      unsubAttention();
      mutationObserver.disconnect();
    };
  }, [enabled, scopedIdsKey, viewportRef, surfaceVisible, covered]);
}
