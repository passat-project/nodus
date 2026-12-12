import { useCallback, useEffect, useRef, useState } from 'react';
import type { GalleryMediaItem } from '@nodus/contracts';

import { fetchConversationGallery } from './gallery-api.js';
import {
  subscribeGalleryMessageDeleted,
  type MediaLightboxRequest,
} from './media-lightbox-store.js';

/** Порог приближения к краю окна галереи для фоновой догрузки (модель Telegram). */
const PRELOAD_EDGE_THRESHOLD = 8;
/** Размер одной страницы двунаправленной подгрузки. */
const GALLERY_PAGE_LIMIT = 30;

/** Дедупликация элементов галереи по id вложения с сохранением хронологического порядка. */
export function mergeUniqueGalleryItems(
  prev: readonly GalleryMediaItem[],
  incoming: readonly GalleryMediaItem[],
  position: 'prepend' | 'append' | 'replace',
): GalleryMediaItem[] {
  const seen = new Set<string>();
  const ordered =
    position === 'replace'
      ? incoming
      : position === 'prepend'
        ? [...incoming, ...prev]
        : [...prev, ...incoming];
  const result: GalleryMediaItem[] = [];
  for (const item of ordered) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    result.push(item);
  }
  return result;
}

/** Состояние сквозной медиа-галереи просмотрщика. */
export interface ChatGalleryState {
  items: GalleryMediaItem[];
  index: number;
  current: GalleryMediaItem | null;
  canPrev: boolean;
  canNext: boolean;
  canForward: boolean;
  goPrev: () => void;
  goNext: () => void;
  goToIndex: (index: number) => void;
}

/**
 * Хук сквозной двунаправленной медиа-галереи (#1465):
 * 1. Открывается мгновенно (0 мс) на локальном кадре `initialItems`.
 * 2. Для режима `conversation` фоном загружает окно вокруг `initialAttachmentId`.
 * 3. При приближении к любому краю окна (`≤ 8` кадров) незаметно подгружает
 *    `older` или `newer` без смещения текущего кадра.
 * 4. Заранее прогревает в кэше браузера соседние картинки (`index ± 1`).
 * 5. При удалении сообщения по WebSocket убирает его кадры и мягко сдвигается
 *    на соседний (либо закрывает просмотрщик, если кадров не осталось).
 */
export function useChatGallery(
  request: MediaLightboxRequest,
  onEmpty: () => void,
): ChatGalleryState {
  const initialList =
    request.context.mode === 'static' ? request.context.items : request.initialItems;

  const [items, setItems] = useState<GalleryMediaItem[]>(initialList);
  const [activeId, setActiveId] = useState<string>(request.initialAttachmentId);
  const [hasOlder, setHasOlder] = useState(false);
  const [hasNewer, setHasNewer] = useState(false);
  const [olderCursor, setOlderCursor] = useState<string | null>(null);
  const [newerCursor, setNewerCursor] = useState<string | null>(null);
  const [canForward, setCanForward] = useState<boolean>(request.context.canForward ?? true);

  const loadingOlderRef = useRef(false);
  const loadingNewerRef = useRef(false);
  const requestRef = useRef(request);
  requestRef.current = request;
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const onEmptyRef = useRef(onEmpty);
  onEmptyRef.current = onEmpty;

  // Сброс при смене запроса открытия.
  useEffect(() => {
    const nextInitial =
      request.context.mode === 'static' ? request.context.items : request.initialItems;
    setItems(nextInitial);
    setActiveId(request.initialAttachmentId);
    setHasOlder(false);
    setHasNewer(false);
    setOlderCursor(null);
    setNewerCursor(null);
    setCanForward(request.context.canForward ?? true);
    loadingOlderRef.current = false;
    loadingNewerRef.current = false;
  }, [request]);

  // Начальная загрузка двунаправленного окна вокруг кликнутого вложения.
  useEffect(() => {
    if (request.context.mode !== 'conversation') return;
    let cancelled = false;
    const { conversationId, kind = 'media', scope, threadRootId = null } = request.context;

    void fetchConversationGallery({
      conversationId,
      kind,
      scope,
      threadRootId,
      aroundAttachmentId: request.initialAttachmentId,
      limit: GALLERY_PAGE_LIMIT,
    })
      .then((page) => {
        if (cancelled) return;
        setCanForward(page.canForward);
        if (page.items.length === 0) return;
        setItems((prev) => {
          const merged = mergeUniqueGalleryItems(prev, page.items, 'replace');
          // Если активный кадр ещё в окне — остаёмся на нём без прыжка.
          if (merged.some((it) => it.id === activeIdRef.current)) return merged;
          // Если локальный кадр был временным/свежим — оставляем его в списке.
          const currentLocal = prev.find((it) => it.id === activeIdRef.current);
          return currentLocal ? [...merged, currentLocal] : merged;
        });
        setHasOlder(page.hasOlder);
        setHasNewer(page.hasNewer);
        setOlderCursor(page.olderCursor);
        setNewerCursor(page.newerCursor);
      })
      .catch(() => {
        // При сетевой ошибке просмотрщик продолжает работать на локальных кадрах сообщения.
      });

    return () => {
      cancelled = true;
    };
  }, [request]);

  const rawIndex = items.findIndex((item) => item.id === activeId);
  const index = rawIndex >= 0 ? rawIndex : items.length > 0 ? 0 : -1;
  const current = index >= 0 ? (items[index] ?? null) : null;

  // Фоновая догрузка более старых медиа при приближении к левому краю.
  const loadOlder = useCallback(() => {
    if (request.context.mode !== 'conversation') return;
    if (!hasOlder || !olderCursor || loadingOlderRef.current) return;
    loadingOlderRef.current = true;
    const { conversationId, kind = 'media', scope, threadRootId = null } = request.context;
    void fetchConversationGallery({
      conversationId,
      kind,
      scope,
      threadRootId,
      cursor: olderCursor,
      direction: 'older',
      limit: GALLERY_PAGE_LIMIT,
    })
      .then((page) => {
        if (requestRef.current !== request) return;
        setItems((prev) => mergeUniqueGalleryItems(prev, page.items, 'prepend'));
        setHasOlder(page.hasOlder);
        setOlderCursor(page.olderCursor);
      })
      .catch(() => {
        // Ошибка догрузки не закрывает просмотрщик; повтор сработает при следующем шаге.
      })
      .finally(() => {
        if (requestRef.current === request) loadingOlderRef.current = false;
      });
  }, [hasOlder, olderCursor, request]);

  // Фоновая догрузка более новых медиа при приближении к правому краю.
  const loadNewer = useCallback(() => {
    if (request.context.mode !== 'conversation') return;
    if (!hasNewer || !newerCursor || loadingNewerRef.current) return;
    loadingNewerRef.current = true;
    const { conversationId, kind = 'media', scope, threadRootId = null } = request.context;
    void fetchConversationGallery({
      conversationId,
      kind,
      scope,
      threadRootId,
      cursor: newerCursor,
      direction: 'newer',
      limit: GALLERY_PAGE_LIMIT,
    })
      .then((page) => {
        if (requestRef.current !== request) return;
        setItems((prev) => mergeUniqueGalleryItems(prev, page.items, 'append'));
        setHasNewer(page.hasNewer);
        setNewerCursor(page.newerCursor);
      })
      .catch(() => {
        // Ошибка догрузки не закрывает просмотрщик.
      })
      .finally(() => {
        if (requestRef.current === request) loadingNewerRef.current = false;
      });
  }, [hasNewer, newerCursor, request]);

  // Автодогрузка краёв окна при навигации.
  useEffect(() => {
    if (index < 0) return;
    if (index <= PRELOAD_EDGE_THRESHOLD) loadOlder();
    if (items.length - 1 - index <= PRELOAD_EDGE_THRESHOLD) loadNewer();
  }, [index, items.length, loadOlder, loadNewer]);

  // Прогрев соседних изображений в кэше браузера для мгновенного листания.
  useEffect(() => {
    if (typeof Image === 'undefined' || index < 0) return;
    const neighbors = [items[index - 1], items[index + 1]];
    for (const neighbor of neighbors) {
      if (!neighbor || neighbor.mediaKind !== 'image') continue;
      const src = neighbor.attachment.url ?? neighbor.attachment.thumbnailUrl;
      if (!src) continue;
      const img = new Image();
      img.src = src;
    }
  }, [index, items]);

  // Живая реакция на удаление сообщения по WebSocket во время просмотра.
  useEffect(() => {
    return subscribeGalleryMessageDeleted((deletedMessageId) => {
      setItems((prev) => {
        if (!prev.some((it) => it.messageId === deletedMessageId)) return prev;
        const currentIdx = prev.findIndex((it) => it.id === activeIdRef.current);
        const next = prev.filter((it) => it.messageId !== deletedMessageId);
        if (next.length === 0) {
          window.queueMicrotask(() => onEmptyRef.current());
          return next;
        }
        if (currentIdx >= 0 && prev[currentIdx]?.messageId === deletedMessageId) {
          const fallback = next[Math.min(currentIdx, next.length - 1)]!;
          setActiveId(fallback.id);
        }
        return next;
      });
    });
  }, []);

  const goToIndex = useCallback(
    (nextIndex: number) => {
      const clamped = Math.max(0, Math.min(nextIndex, items.length - 1));
      const target = items[clamped];
      if (target) setActiveId(target.id);
    },
    [items],
  );

  const goPrev = useCallback(() => {
    if (index > 0) goToIndex(index - 1);
  }, [goToIndex, index]);

  const goNext = useCallback(() => {
    if (index >= 0 && index < items.length - 1) goToIndex(index + 1);
  }, [goToIndex, index, items.length]);

  return {
    items,
    index,
    current,
    canPrev: index > 0,
    canNext: index >= 0 && index < items.length - 1,
    canForward,
    goPrev,
    goNext,
    goToIndex,
  };
}
