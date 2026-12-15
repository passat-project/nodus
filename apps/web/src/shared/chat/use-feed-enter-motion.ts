import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import type { ChatMessage } from '@nodus/contracts';

import {
  animateFeedAppend,
  getMessageEnterKind,
  isFeedAppendAnimating,
  markIncomingMessage,
  type FeedEnterKind,
} from './feed-enter-motion.js';
import { stableMessageKey } from './message-key.js';
import { NEAR_BOTTOM_PX, useCanAutoFollowRef } from './use-incoming-follow.js';

/** Минимальный набор полей сообщения для отслеживания появления в хвосте ленты. */
export type FeedMotionItem = Pick<ChatMessage, 'id' | 'clientMessageId' | 'author'>;

interface ViewportSnapshot {
  scrollHeight: number;
  clientHeight: number;
  scrollTop: number;
  groupHeight: number;
  maxScroll: number;
  atBottom: boolean;
}

/** Находит контейнер `MessageGroup` внутри вьюпорта ленты для FLIP-подъёма коротких лент. */
function findMessageGroup(viewport: HTMLElement): HTMLElement | null {
  return viewport.querySelector<HTMLElement>('[data-slot="message-group"]');
}

/** Снимает живой снимок геометрии вьюпорта; `groupHeight` читается при `maxScroll <= 1` либо по `forceGroup` (переполнение короткой ленты). */
function readSnapshot(viewport: HTMLElement, forceGroup = false): ViewportSnapshot {
  const scrollHeight = viewport.scrollHeight;
  const clientHeight = viewport.clientHeight;
  const scrollTop = viewport.scrollTop;
  const maxScroll = Math.max(0, scrollHeight - clientHeight);
  const group = maxScroll <= 1 || forceGroup ? findMessageGroup(viewport) : null;
  return {
    scrollHeight,
    clientHeight,
    scrollTop,
    groupHeight: group ? group.getBoundingClientRect().height : 0,
    maxScroll,
    atBottom: maxScroll - scrollTop <= NEAR_BOTTOM_PX,
  };
}

/**
 * Хук плавного подъёма ленты при добавлении своего или входящего сообщения у низа (#1525).
 *
 * ВАЖНО ПО ПОРЯДКУ ВЫЗОВА: объявляется в хосте ленты (`ConversationPane`, `ThreadPane`,
 * `ChannelFeed`, `NotesPane`) СТРОГО ДО `useFeedWindow`, чтобы его `useLayoutEffect`
 * успел подавить мгновенный телепорт `pinBottom` (`suppressFeedPinBottom`) в том же
 * коммите до прохода геометрии окна.
 */
export function useFeedEnterMotion({
  items,
  meId,
  viewportRef,
  enabled,
  onAfterAppend,
}: {
  items: readonly FeedMotionItem[];
  meId: string | undefined;
  viewportRef: RefObject<HTMLElement | null>;
  /** Выключено во время фазы якорения при открытии беседы. */
  enabled: boolean;
  /** Синхронизация якоря и окна ленты после завершения плавного подъёма. */
  onAfterAppend?: () => void;
}): void {
  const canAutoFollow = useCanAutoFollowRef();
  const prevLastKeyRef = useRef<string | null>(null);
  // Набор стабильных ключей прошлого коммита: отличает реально новое сообщение в
  // хвосте от отката хвоста назад после удаления одного или пачки сообщений (#1525).
  const prevKeysRef = useRef<Set<string>>(new Set());
  const snapshotRef = useRef<ViewportSnapshot | null>(null);
  const cancelRef = useRef<(() => void) | null>(null);
  const onAfterAppendRef = useRef(onAfterAppend);
  onAfterAppendRef.current = onAfterAppend;

  // Поддерживаем актуальный снимок положения прокрутки и габаритов между рендерами
  // (в т.ч. при росте многострочного композера в короткой ленте, где `scroll` не стреляет).
  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const sync = (): void => {
      if (isFeedAppendAnimating(viewport)) return;
      snapshotRef.current = readSnapshot(viewport);
    };
    sync();
    viewport.addEventListener('scroll', sync, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(sync);
    observer?.observe(viewport);
    return () => {
      viewport.removeEventListener('scroll', sync);
      observer?.disconnect();
      cancelRef.current?.();
      cancelRef.current = null;
    };
  }, [viewportRef]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const last = items[items.length - 1];
    const nextKey = last ? stableMessageKey(last) : null;
    const prevKey = prevLastKeyRef.current;
    const prevKeys = prevKeysRef.current;
    const wasAlreadyInFeed = nextKey !== null && prevKeys.has(nextKey);
    prevLastKeyRef.current = nextKey;
    prevKeysRef.current = new Set(items.map(stableMessageKey));

    if (!viewport) return;
    const prevSnap = snapshotRef.current;
    // Если до вставки лента была короткой (`maxScroll <= 1`), меряем `groupHeight`
    // даже когда новое сообщение переполнило вьюпорт, чтобы FLIP-часть не потерялась (#1525).
    const nextSnap = readSnapshot(viewport, (prevSnap?.maxScroll ?? 0) <= 1);
    snapshotRef.current = nextSnap;

    // Первая загрузка, якорная фаза, хвост не изменился или хвост сдвинулся назад
    // на уже существовавшее сообщение (удаление одного/пачки сообщений в конце ленты).
    if (
      !enabled ||
      !prevSnap ||
      prevKey === null ||
      nextKey === null ||
      prevKey === nextKey ||
      wasAlreadyInFeed
    ) {
      return;
    }

    const isMine = last?.author.id === meId;
    const registeredKind = getMessageEnterKind(nextKey);
    let kind: FeedEnterKind | null = null;

    if (isMine && (registeredKind === 'send' || registeredKind === 'send-burst')) {
      kind = registeredKind;
    } else if (!isMine && prevSnap.atBottom && canAutoFollow.current()) {
      // Входящее чужое сообщение у низа: помечаем его, если пришло не из WS (например, рефеч).
      if (!registeredKind) markIncomingMessage(nextKey);
      kind = 'incoming';
    }

    if (!kind) return;

    // Пользователь читал историю высоко сверху и нажал Enter — перелёт ведёт ScrollEndResponder.
    if (!prevSnap.atBottom) return;

    const addedHeight = Math.max(
      0,
      nextSnap.groupHeight - prevSnap.groupHeight,
      nextSnap.scrollHeight - prevSnap.scrollHeight,
    );
    if (addedHeight <= 0.5) return;

    const group = findMessageGroup(viewport);
    cancelRef.current = animateFeedAppend({
      viewport,
      group,
      metrics: {
        prevMaxScroll: prevSnap.maxScroll,
        prevClientHeight: prevSnap.clientHeight,
        clientHeight: nextSnap.clientHeight,
        scrollHeight: nextSnap.scrollHeight,
        // Берём живой `viewport.scrollTop` (при быстрой очереди `prevSnap` мог
        // отставать от текущей точки идущей анимации и откидывал бы скролл назад).
        scrollTop: nextSnap.scrollTop,
        addedHeight,
        kind,
      },
      onDone: () => {
        cancelRef.current = null;
        snapshotRef.current = readSnapshot(viewport);
        onAfterAppendRef.current?.();
      },
    });
  }, [canAutoFollow, enabled, items, meId, viewportRef]);
}
