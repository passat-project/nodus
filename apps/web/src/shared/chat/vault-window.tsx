import { ArrowLeft } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import type { FavoriteCard, VaultItemType } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';

import { useViewerHost } from '../files/viewer-host.js';
import { useViewerStore } from '../files/viewer-store.js';
import { consumeEscape, hasOpenPopperLayer, isEscapePassthrough } from '../lib/overlay-layers.js';
import { DRAWER_WIDTH_TRANSITION } from '../ui/panel/drawer-motion.js';
import { useFrameReady } from '../ui/use-frame-ready.js';
import { useInfiniteSentinel } from '../views/use-infinite-sentinel.js';
import { useMediaLightboxStore } from './media-lightbox-store.js';
import { useConversationVault, useProjectVault, vaultItems } from './vault-api.js';
import { favoriteVaultItems, vaultCategoryLabel, type VaultDisplayItem } from './vault-list.js';
import { VaultWindowBody } from './vault-window-body.js';

export { groupByDay } from './vault-window-body.js';

/**
 * Окно категории витрины (ревизия #211 05.10, реф Telegram/Битрикс24): клик
 * по строке категории панели-профиля — поверх ВСЕЙ панели (включая её
 * верхний бар) выезжает вертикальный список превью с разделителями дней.
 * В шапке — только «назад» слева (канон окон поверх панели, крестиков нет).
 * Обёртка смонтирована ПОСТОЯННО (w-0 в покое — закон выдвижных поверхностей).
 */
export function VaultWindow({
  conversationId,
  projectId,
  type,
  cards,
  extraItems,
  onClose,
  onJumpConversation,
}: {
  /** Идентификатор беседы; может отсутствовать при показе только файлов карточки (#495). */
  conversationId?: string | null;
  /** Агрегированная витрина проекта («О проекте», #1510): читает вложения всех доступных веток. */
  projectId?: string | null;
  /** Открытая категория (null — окно закрыто). */
  type: VaultItemType | null;
  /** Карточный режим («Избранное»): элементы из звёзд, не из API-витрины. */
  cards?: FavoriteCard[] | null;
  /** Дополнительные элементы самой сущности (например, файлы карточки задачи #495), объединяемые с чатом. */
  extraItems?: VaultDisplayItem[];
  onClose: () => void;
  /** Переход к сообщению ветки проекта из агрегированной витрины (#1510). */
  onJumpConversation?: (
    conversationId: string,
    messageId: string,
    threadRootId: string | null,
  ) => void;
}) {
  const openedRef = useRef<VaultItemType | null>(null);
  if (type !== null) openedRef.current = type;
  const ready = useFrameReady();
  const viewer = useViewerHost();
  const opened = openedRef.current;
  const isOpen = type !== null;
  useEffect(() => {
    if (!isOpen) return;
    function onKey(event: KeyboardEvent) {
      if (event.key !== 'Escape' || (event.defaultPrevented && !isEscapePassthrough(event))) return;
      if (
        useViewerStore.getState().target ||
        useMediaLightboxStore.getState().request ||
        hasOpenPopperLayer()
      ) {
        return;
      }
      consumeEscape(event);
      event.preventDefault();
      onClose();
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const cardMode = cards !== undefined && cards !== null;
  const projectMode = Boolean(projectId) && !cardMode;
  const effectiveConversationId = conversationId ?? '';
  const convQuery = useConversationVault(
    effectiveConversationId,
    openedRef.current ?? 'image',
    null,
    !cardMode && !projectMode && isOpen && effectiveConversationId.length > 0,
  );
  const projectQuery = useProjectVault(
    projectId ?? '',
    openedRef.current ?? 'image',
    projectMode && isOpen,
  );
  const query = projectMode ? projectQuery : convQuery;
  const cardItems = useMemo(
    () => (cardMode && opened ? favoriteVaultItems(cards, opened) : null),
    [cardMode, cards, opened],
  );
  const hasExtraItems = Boolean(extraItems && extraItems.length > 0);
  const serverItems = useMemo(() => (cardMode ? [] : vaultItems(query)), [cardMode, query]);
  // Объединяем серверные вложения беседы и файлы самой карточки по убыванию даты (#495).
  const displayItems = useMemo<VaultDisplayItem[]>(() => {
    if (cardItems) return cardItems;
    if (!opened || !extraItems || extraItems.length === 0) return serverItems;
    const filteredExtra = extraItems.filter((item) => item.type === opened);
    if (filteredExtra.length === 0) return serverItems;
    if (serverItems.length === 0) {
      return [...filteredExtra].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }
    return [...filteredExtra, ...serverItems].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt),
    );
  }, [cardItems, extraItems, opened, serverItems]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  useInfiniteSentinel(scrollRef, sentinelRef, {
    hasNextPage: cardMode ? false : query.hasNextPage,
    isFetchingNextPage: query.isFetchingNextPage,
    onLoadMore: () => void query.fetchNextPage(),
  });

  return (
    <div
      data-chat-subwindow-open={isOpen ? 'true' : undefined}
      aria-hidden={type === null}
      inert={type === null}
      className="pointer-events-none absolute inset-0 z-10 flex justify-end"
    >
      <div
        className={cn(
          'pointer-events-auto flex h-full min-w-0 flex-col overflow-hidden border-l border-border bg-card',
          DRAWER_WIDTH_TRANSITION,
          type !== null && ready ? 'w-full' : 'w-0',
        )}
      >
        {opened !== null ? (
          <>
            <div className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-3">
              <Button
                variant="ghost"
                size="icon"
                className="shrink-0 hover:bg-accent"
                onClick={onClose}
                aria-label={ui.common.back}
                title={ui.common.back}
              >
                <ArrowLeft />
              </Button>
              <span className="min-w-0 flex-1 truncate text-sm font-medium">
                {vaultCategoryLabel(opened)}
              </span>
            </div>
            <VaultWindowBody
              conversationId={conversationId}
              cardMode={cardMode}
              projectMode={projectMode}
              hasExtraItems={hasExtraItems}
              type={opened}
              items={displayItems}
              isLoading={
                cardMode || (!projectMode && effectiveConversationId.length === 0)
                  ? false
                  : query.isLoading
              }
              scrollRef={scrollRef}
              sentinelRef={sentinelRef}
              onOpenFile={(target, options) => {
                viewer.open(target, options);
                if (viewer.embedded) onClose();
              }}
              onJumpConversation={onJumpConversation}
            />
          </>
        ) : null}
      </div>
    </div>
  );
}
