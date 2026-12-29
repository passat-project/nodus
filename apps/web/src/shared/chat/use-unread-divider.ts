import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import type { ChatMessage } from '@nodus/contracts';

import { isUserActive, subscribeAttention } from '../attention/attention-store.js';
import { useModalLayerCovered } from '../attention/modal-layers.js';
import { useSurfaceVisible } from '../lib/surface-visibility.js';
import { effectiveReadSeq, findFirstUnreadId } from './unread-divider.js';
import { isAtBottom } from './use-incoming-follow.js';

/** Допуск нижней кромки вьюпорта (px) при проверке «сообщение ниже видимой области». */
const BELOW_VIEWPORT_TOLERANCE_PX = 4;

/**
 * Находится ли строка `messageId` ниже видимой области вьюпорта (аналог
 * Telegram Desktop `HistoryWidget::createUnreadBarIfBelowVisibleArea`, #1460):
 * - пользователь обязан быть НЕ у низа ленты (`!isAtBottom`);
 * - если строка смонтирована в DOM — её верхняя грань не выше нижней кромки
 *   вьюпорта (вставка плашки над ней не сдвигает видимые сообщения ни на 1 px);
 * - если строки нет в DOM (виртуализированный хвост за пределами окна) —
 *   проверяем, что в DOM сейчас показаны только более старые сообщения.
 */
export function isMessageBelowViewport(
  viewport: HTMLElement,
  messageId: string,
  items: readonly ChatMessage[],
): boolean {
  if (isAtBottom(viewport)) return false;
  const vpBottom = viewport.getBoundingClientRect().bottom;
  const row = viewport.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(messageId)}"]`);
  if (row) {
    return row.getBoundingClientRect().top >= vpBottom - BELOW_VIEWPORT_TOLERANCE_PX;
  }
  // Строка вне DOM (окно ленты #1134): убеждаемся, что она действительно
  // новее самого нового смонтированного в DOM ряда, а не выше экрана.
  const target = items.find((m) => m.id === messageId);
  if (!target || target.seq <= 0) return false;
  const mounted = viewport.querySelectorAll<HTMLElement>('[data-message-id]');
  if (mounted.length === 0) return false;
  const seqById = new Map(items.map((m) => [m.id, m.seq]));
  let maxMountedSeq = 0;
  for (const el of mounted) {
    const id = el.dataset.messageId;
    const seq = id ? seqById.get(id) : undefined;
    if (seq !== undefined && seq > maxMountedSeq) maxMountedSeq = seq;
  }
  return maxMountedSeq > 0 && target.seq > maxMountedSeq;
}

/**
 * Плашка «Непрочитанные сообщения» (#845, #1460).
 *
 * В ПОКОЕ плашка статична: она не двигается от прочтения, входящих и своей
 * отправки — поэтому лента не дёргается. Живая граница (первый непрочитанный
 * по максимуму серверного и локального знаков) считается постоянно, а
 * переставляется плашка в двух безопасных случаях без скачков:
 *  1) При навигации кнопкой «вниз» (`syncToLive`, через `flushSync`), когда
 *     движение маскируется плавной анимацией прокрутки.
 *  2) Заблаговременно за кадром (`createUnreadBarIfBelowVisibleArea`, #1460):
 *     если плашки ещё нет (`dividerId === null`), пользователь прокрутил
 *     историю вверх и новые сообщения пришли ниже видимого экрана — плашка
 *     тихо встаёт над первым новым (0 px сдвига видимой области).
 *
 * На открытии диалога граница снимается по серверному знаку на момент маунта
 * (та же точка, что у якоря ленты): если читать нечего — плашки нет.
 * Модель-эталон: Telegram Desktop `UnreadBar` + `createUnreadBarIfBelowVisibleArea`.
 */
export function useUnreadDivider({
  items,
  unreadCount,
  serverReadSeq,
  localReadSeq,
  meId,
  viewportRef,
  enabled = true,
}: {
  items: readonly ChatMessage[];
  /** `unreadCount` беседы: сервер — судья «есть ли что читать». */
  unreadCount: number;
  /** `myLastReadSeq` списка бесед (живой, отстаёт от квитанций). */
  serverReadSeq: number | null;
  /** Локальный знак прочтения ленты (`useLocalReadSeq`) — снимает отставание. */
  localReadSeq: number | null;
  /** Автор своих сообщений: они границей не бывают. */
  meId?: string;
  /** Вьюпорт ленты для заблаговременной постановки плашки за нижним краем (#1460). */
  viewportRef?: RefObject<HTMLElement | null>;
  /** Выключено во время фазы якоря открытия, чтобы не мешать начальной позиции. */
  enabled?: boolean;
}): {
  /** id сообщения, над которым стоит плашка; null — плашки нет. */
  dividerId: string | null;
  /** Актуальное первое непрочитанное сообщение (для фонового автодогона без отброса к старой плашке, #1611). */
  liveUnreadId: string | null;
  /** Снимок `myLastReadSeq` на маунте — порог якоря открытия. */
  openReadSeq: number | null;
  /** Переставить плашку на ЖИВУЮ границу — только в момент анимации
   *  прокрутки (кнопка «вниз»); движение маскируется движением ленты.
   *  Возвращает id, на который встала плашка, — стрелка летит ровно туда же. */
  syncToLive: () => string | null;
} {
  // Снимок открытия: по нему ставится стартовая плашка (и якорь ленты).
  const [openMeta] = useState(() => ({ hadUnread: unreadCount > 0, readSeq: serverReadSeq }));
  const openLiveId = useMemo(
    () => (openMeta.hadUnread ? findFirstUnreadId(items, openMeta.readSeq, meId) : null),
    [items, openMeta, meId],
  );
  const [dividerId, setDividerId] = useState<string | null>(null);
  // Стартовая плашка — один раз, как только целевое сообщение попало в
  // загруженное окно (история может догрузиться после маунта). Флаг важен:
  // после syncToLive в null эффект не должен «воскресить» стартовую границу.
  const seededRef = useRef(false);
  useLayoutEffect(() => {
    if (seededRef.current) return;
    if (dividerId === null && openLiveId === null) return;
    seededRef.current = true;
    if (dividerId === null) setDividerId(openLiveId);
  }, [dividerId, openLiveId]);

  // Живая граница: обновляется постоянно, но в DOM попадает только по
  // syncToLive, за нижним краем экрана (когда плашки ещё нет) либо при приходе
  // новых сообщений в неактивном/свёрнутом окне, когда старой плашки не было.
  // Уже стоящая на экране плашка НИКОГДА не исчезает и не прыгает при потере
  // фокуса, простое или открытии модалки — снимается/переставляется только при
  // выходе из чата (Esc/переключение) либо по стрелке «вниз» (#845, #1611).
  const currentReadSeq = effectiveReadSeq(serverReadSeq, localReadSeq);
  const liveId = useMemo(() => {
    if (unreadCount <= 0) return null;
    return findFirstUnreadId(items, currentReadSeq, meId);
  }, [items, unreadCount, currentReadSeq, meId]);
  const liveRef = useRef(liveId);
  liveRef.current = liveId;

  const surfaceVisible = useSurfaceVisible();
  const covered = useModalLayerCovered();
  const [attentionTick, setAttentionTick] = useState(0);
  useEffect(() => subscribeAttention(() => setAttentionTick((n) => n + 1)), []);
  const userActive = isUserActive() && surfaceVisible && !covered;

  // Фиксация скрытия вкладки `<Activity>` (Р8 #1992): cleanup эффекта запоминает
  // `lastSeenSeqRef`, а при возврате `hidden → visible` (если пришли чужие сообщения
  // с `seq > lastSeenSeqRef` и старой плашки нет) ставит плашку «Непрочитанные».
  const wasHiddenRef = useRef(false);
  const lastSeenSeqRef = useRef<number | null>(null);
  const latestReadMetaRef = useRef({ currentReadSeq, items });
  latestReadMetaRef.current = { currentReadSeq, items };

  useEffect(() => {
    return () => {
      wasHiddenRef.current = true;
      const { currentReadSeq: readEdge, items: currentItems } = latestReadMetaRef.current;
      let maxSeq = readEdge ?? 0;
      for (const item of currentItems) {
        if (item.seq > maxSeq) maxSeq = item.seq;
      }
      lastSeenSeqRef.current = readEdge !== null ? readEdge : maxSeq > 0 ? maxSeq : null;
    };
  }, []);

  useLayoutEffect(() => {
    if (!enabled || !wasHiddenRef.current) return;
    wasHiddenRef.current = false;
    if (dividerId !== null || lastSeenSeqRef.current === null) return;
    const firstAfterHide = findFirstUnreadId(items, lastSeenSeqRef.current, meId);
    if (firstAfterHide !== null) {
      seededRef.current = true;
      setDividerId(firstAfterHide);
    }
  }, [enabled, dividerId, items, meId]);

  // Появление плашки над новыми сообщениями в неактивном/свёрнутом окне (#1569, #1611):
  // только когда старой плашки ещё нет (`dividerId === null`), чтобы при возврате
  // к чату новая фоновая пачка была отмечена; уже стоящую плашку не трогаем.
  useLayoutEffect(() => {
    if (!enabled || userActive || dividerId !== null || liveId === null) return;
    seededRef.current = true;
    setDividerId(liveId);
  }, [enabled, userActive, dividerId, liveId, attentionTick]);

  // Заблаговременная постановка плашки за нижним краем (Telegram
  // `createUnreadBarIfBelowVisibleArea`, #1460): пока пользователь читает
  // историю наверху и плашки нет, первое пришедшее внизу непрочитанное сразу
  // получает плашку — без сдвига экрана (оно ниже видимой области).
  useLayoutEffect(() => {
    if (!enabled || dividerId !== null || liveId === null) return;
    const viewport = viewportRef?.current;
    if (!viewport) return;
    if (isMessageBelowViewport(viewport, liveId, items)) {
      seededRef.current = true;
      setDividerId(liveId);
    }
  }, [enabled, dividerId, liveId, viewportRef, items]);

  const syncToLive = useCallback((): string | null => {
    const target = liveRef.current;
    setDividerId(target);
    return target;
  }, []);

  return { dividerId, liveUnreadId: liveId, openReadSeq: openMeta.readSeq, syncToLive };
}
