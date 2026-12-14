import { useMemo, type RefObject } from 'react';
import type { GalleryMediaItem, VaultItem, VaultItemType } from '@nodus/contracts';
import { Empty, EmptyTitle } from '@nodus/ui/components/empty';

import type { ViewerTarget } from '../files/viewer-store.js';
import { localIsoDay } from '../lib/local-day.js';
import { useChatHostNavigation } from './chat-host.js';
import { DayChip } from './day-chip.js';
import { galleryItemFromVault } from './gallery-api.js';
import { useJumpStore } from './jump-store.js';
import { useMediaLightboxStore } from './media-lightbox-store.js';
import { formatDayLabel } from './message-groups.js';
import { useVaultJump, withThreadMark } from './use-vault-jump.js';
import {
  MediaTile,
  VaultLinkCard,
  VaultRow,
  toViewerTarget,
  vaultCategoryEmpty,
  vaultRowIcon,
  vaultRowMeta,
} from './vault-list.js';

/**
 * Тело окна витрины (вынесено из `vault-window.tsx`, I5): группы по дню отправки —
 * картинки/видео сеткой 3 колонки с лайтбоксом (#250, #1465), файлы/аудио строками,
 * ссылки карточками. В `projectMode` поддерживает подпись источника-ветки и переход
 * к корневым сообщениям других веток проекта (#1510).
 */
export function VaultWindowBody({
  conversationId,
  cardMode,
  projectMode,
  type,
  items,
  isLoading,
  scrollRef,
  sentinelRef,
  onOpenFile,
  onJumpConversation,
}: {
  conversationId: string;
  cardMode: boolean;
  projectMode: boolean;
  type: VaultItemType;
  items: VaultItem[];
  isLoading: boolean;
  scrollRef: RefObject<HTMLDivElement | null>;
  sentinelRef: RefObject<HTMLDivElement | null>;
  onOpenFile: (target: ViewerTarget) => void;
  onJumpConversation?: (
    conversationId: string,
    messageId: string,
    threadRootId: string | null,
  ) => void;
}) {
  const defaultJump = useVaultJump();
  const jump = onJumpConversation ?? defaultJump;
  const nav = useChatHostNavigation();
  const groups = useMemo(() => groupByDay(items), [items]);
  // Элементы витрины приходят свежими сверху — разворачиваем в хронологию ASC для
  // единой оси стрелок просмотрщика (← старее, → новее, #1465).
  const mediaGalleryItems = useMemo<GalleryMediaItem[]>(() => {
    const out: GalleryMediaItem[] = [];
    for (let i = items.length - 1; i >= 0; i -= 1) {
      const mapped = galleryItemFromVault(items[i]!, items.length - 1 - i);
      if (mapped) out.push(mapped);
    }
    return out;
  }, [items]);

  const openVaultMedia = (attachmentId: string, mediaKind: 'image' | 'video') => {
    useMediaLightboxStore.getState().open({
      initialAttachmentId: attachmentId,
      initialItems: mediaGalleryItems,
      context:
        cardMode || projectMode
          ? { mode: 'static', items: mediaGalleryItems, canForward: true }
          : { mode: 'conversation', conversationId, kind: mediaKind, scope: 'all' },
      onNavigate:
        onJumpConversation || nav
          ? (cid, tid) => {
              if (onJumpConversation) {
                const pending = useJumpStore.getState().target;
                onJumpConversation(cid, pending?.messageId ?? '', tid);
              } else if (nav && (cardMode || projectMode || tid)) {
                nav.openConversation(cid, tid);
              }
            }
          : undefined,
    });
  };

  /** Формирует подпись метаданных элемента витрины с опциональным источником ветки проекта (#1510). */
  const formatMeta = (base: string, item: VaultItem) =>
    withThreadMark(item.sourceLabel ? `${item.sourceLabel} · ${base}` : base, item.threadRootId);

  return (
    <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto p-4">
      {items.length === 0 && !isLoading ? (
        <div className="flex h-full items-center justify-center">
          <Empty>
            <EmptyTitle>{vaultCategoryEmpty(type)}</EmptyTitle>
          </Empty>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {groups.map((group) => (
            <section key={group.key} className="flex flex-col gap-2">
              <DayChip label={formatDayLabel(group.items[0]!.createdAt)} />
              {type === 'image' || type === 'video' ? (
                <div className="grid grid-cols-3 gap-1.5">
                  {group.items.map((item) =>
                    item.type === 'image' ? (
                      <MediaTile
                        key={item.attachment.id}
                        name={item.attachment.name}
                        meta={formatMeta(
                          `${item.author.displayName} · ${formatDay(item.createdAt)}`,
                          item,
                        )}
                        src={item.attachment.thumbnailUrl ?? undefined}
                        onOpen={() => openVaultMedia(item.attachment.id, 'image')}
                        onJump={() => jump(item.conversationId, item.messageId, item.threadRootId)}
                      />
                    ) : item.type === 'video' ? (
                      <MediaTile
                        key={item.attachment.id}
                        name={item.attachment.name}
                        meta={formatMeta(
                          `${item.author.displayName} · ${formatDay(item.createdAt)}`,
                          item,
                        )}
                        src={item.attachment.thumbnailUrl ?? undefined}
                        isVideo
                        durationMs={item.attachment.durationMs ?? null}
                        onOpen={() => openVaultMedia(item.attachment.id, 'video')}
                        onJump={() => jump(item.conversationId, item.messageId, item.threadRootId)}
                      />
                    ) : null,
                  )}
                </div>
              ) : type === 'link' ? (
                group.items.map((item) =>
                  item.type === 'link' ? (
                    <VaultLinkCard
                      key={`${item.messageId}:${item.url}`}
                      url={item.url}
                      preview={item.preview}
                      author={
                        item.sourceLabel
                          ? `${item.sourceLabel} · ${item.author.displayName}`
                          : item.author.displayName
                      }
                      createdAt={item.createdAt}
                      conversationId={item.conversationId}
                      messageId={item.messageId}
                      threadRootId={item.threadRootId}
                      onJump={
                        onJumpConversation
                          ? () => jump(item.conversationId, item.messageId, item.threadRootId)
                          : undefined
                      }
                    />
                  ) : null,
                )
              ) : (
                group.items.flatMap((item) =>
                  item.type === 'image' || item.type === 'link'
                    ? []
                    : [
                        <VaultRow
                          key={item.attachment.id}
                          icon={vaultRowIcon(item)}
                          title={item.attachment.name}
                          meta={formatMeta(vaultRowMeta(item), item)}
                          downloadUrl={item.attachment.url ?? undefined}
                          conversationId={item.conversationId}
                          messageId={item.messageId}
                          threadRootId={item.threadRootId}
                          onOpen={() => onOpenFile(toViewerTarget(item.attachment))}
                          onJump={
                            onJumpConversation
                              ? () => jump(item.conversationId, item.messageId, item.threadRootId)
                              : undefined
                          }
                        />,
                      ],
                )
              )}
            </section>
          ))}
        </div>
      )}
      <div ref={sentinelRef} aria-hidden className="h-px" />
    </div>
  );
}

/** Группировка по локальному дню отправки (#782): ось витрины — новые сверху. */
export function groupByDay(items: VaultItem[]): { key: string; items: VaultItem[] }[] {
  const groups: { key: string; items: VaultItem[] }[] = [];
  for (const item of items) {
    const key = localIsoDay(item.createdAt) ?? item.createdAt.slice(0, 10);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(item);
    else groups.push({ key, items: [item] });
  }
  return groups;
}

/** Короткая дата плитки (без повторения автора — контекст и так виден). */
function formatDay(iso: string): string {
  return new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' }).format(new Date(iso));
}
