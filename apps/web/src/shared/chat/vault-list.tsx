import { Download, Link2, MessagesSquare } from 'lucide-react';
import type { MouseEvent, ReactNode } from 'react';
import {
  DEFAULT_MAX_MESSAGE_URLS,
  extractHttpUrlsFromText,
  ui,
  type FavoriteCard,
  type LinkPreview,
  type MessageAttachment,
  type VaultItem,
  type VaultItemType,
} from '@nodus/contracts';

import { FileTypeIcon } from '../files/file-type-icon.js';
import { newTabClickOptions } from '../files/open-file-tab.js';
import type { ViewerOpenOptions } from '../files/viewer-host.js';
import { formatBytes, formatDateTimeShort } from '../lib/format.js';
import { useVaultJump, withThreadMark } from './use-vault-jump.js';
import { MediaTile, type VaultDisplayItem } from './vault-media-tile.js';

export { MediaTile, type VaultDisplayItem };

/**
 * Рендереры элементов витрины (#211, ревизия 05.10): строка вложения,
 * карточка ссылки и карта избранного (`MediaTile` вынесена в `vault-media-tile.tsx`).
 */

/** Строка вложения (файл/видео/аудио): основное действие строкой
 *  (просмотрщик), справа при ховере — «скачать» и «показать в чате» (если есть сообщение). */
export function VaultRow({
  icon,
  title,
  meta,
  conversationId,
  messageId,
  threadRootId,
  onOpen,
  onJump,
  downloadUrl,
}: {
  icon: ReactNode;
  title: string;
  meta: string;
  conversationId: string | null;
  messageId: string | null;
  threadRootId: string | null;
  onOpen?: (options?: ViewerOpenOptions) => void;
  /** Переопределение перехода к сообщению (например, для агрегированной витрины проекта #1510). */
  onJump?: () => void;
  downloadUrl?: string;
}) {
  const vaultJump = useVaultJump();
  const canJump = Boolean(onJump || (conversationId && messageId));
  const jump = () => {
    if (onJump) onJump();
    else if (conversationId && messageId) vaultJump(conversationId, messageId, threadRootId);
  };
  const isActionTarget = (event: MouseEvent) =>
    event.target instanceof Element && Boolean(event.target.closest('a, [role="button"]'));
  return (
    <button
      type="button"
      onClick={(event) => onOpen?.(newTabClickOptions(event))}
      onMouseDown={(event) => {
        if (event.button === 1 && !isActionTarget(event)) event.preventDefault();
      }}
      onAuxClick={(event) => {
        if (event.button === 1 && !isActionTarget(event)) {
          event.preventDefault();
          onOpen?.({ newTab: true, background: true });
        }
      }}
      className="group flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left transition-colors hover:bg-accent"
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-muted/60">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm">{title}</span>
        <span className="block truncate text-xs text-muted-foreground tabular-nums">{meta}</span>
      </span>
      <span className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
        {downloadUrl ? (
          <a
            href={downloadUrl}
            download
            aria-label={ui.chat.download}
            title={ui.chat.download}
            onClick={(event) => event.stopPropagation()}
            className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Download className="size-3.5" strokeWidth={1.75} />
          </a>
        ) : null}
        {canJump ? (
          <span
            role="button"
            tabIndex={0}
            aria-label={ui.chat.showInChat}
            title={ui.chat.showInChat}
            onClick={(event) => {
              event.stopPropagation();
              jump();
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.stopPropagation();
                event.preventDefault();
                jump();
              }
            }}
            className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <MessagesSquare className="size-3.5" strokeWidth={1.75} />
          </span>
        ) : null}
      </span>
    </button>
  );
}

/** Карточка ссылки (реф Битрикс24 «Ссылки из сообщений»): домен сверху,
 *  адрес строкой, автор · дата; клик по ссылке — внешнее открытие, hover-кнопка
 *  «Показать в чате» вынесена соседом вне `<a>`, чтобы capture-перехватчик ссылок
 *  в десктоп-оболочке не открывал URL вместо прыжка к сообщению.
 *  Превью сайта появится с OG-карточками (#212). */
export function VaultLinkCard({
  url,
  preview,
  author,
  createdAt,
  conversationId,
  messageId,
  threadRootId,
  onJump,
}: {
  url: string;
  /** Снимок кэша превью (#212): готовое — заголовок/миниатюра вместо голого
   *  адреса; null/pending/failed — прежний вид (фолбэк, спека). */
  preview: LinkPreview | null;
  author: string;
  createdAt: string;
  conversationId: string;
  messageId: string;
  threadRootId: string | null;
  /** Переопределение перехода к сообщению (агрегированная витрина проекта #1510). */
  onJump?: () => void;
}) {
  const vaultJump = useVaultJump();
  const jump = () => (onJump ? onJump() : vaultJump(conversationId, messageId, threadRootId));
  let domain = url;
  try {
    domain = new URL(url).host;
  } catch {
    /* непарсимый URL — показываем как есть */
  }
  const ready = preview?.status === 'ready';
  return (
    <div className="group flex w-full items-center gap-1 rounded-lg p-1.5 transition-colors hover:bg-accent">
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
      >
        {ready && preview.imageUrl ? (
          <img
            src={preview.imageUrl}
            alt={preview.title ?? domain}
            loading="lazy"
            className="h-10 w-10 shrink-0 rounded-md object-cover"
          />
        ) : (
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-muted/60">
            <Link2 className="size-4 text-muted-foreground" strokeWidth={1.75} />
          </span>
        )}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-xs text-muted-foreground">{domain}</span>
          {/* Адрес — токен ссылок проекта (text-info): primary в тёмной теме
              почти белый, акцент терялся (визуальный гейт #211 раунд 2).
              Готовое превью — заголовок вместо адреса (#212, спека витрины). */}
          <span className="block truncate text-sm text-info">
            {ready && preview.title ? preview.title : url}
          </span>
          <span className="block truncate text-xs text-muted-foreground tabular-nums">
            {withThreadMark(`${author} · ${formatDateTimeShort(createdAt)}`, threadRootId)}
          </span>
        </span>
      </a>
      {/* Кнопка-сосед вне `<a>`: валидная разметка и защита от capture-перехвата ссылок в десктопе. */}
      <button
        type="button"
        aria-label={ui.chat.showInChat}
        title={ui.chat.showInChat}
        onClick={jump}
        className="shrink-0 rounded-md p-1.5 text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
      >
        <MessagesSquare className="size-3.5" strokeWidth={1.75} />
      </button>
    </div>
  );
}

/** Иконка строки по категории: FileTypeIcon знает video/audio mime. */
export function vaultRowIcon(item: VaultDisplayItem): ReactNode {
  return item.type === 'document' || item.type === 'video' || item.type === 'audio' ? (
    <FileTypeIcon mime={item.attachment.mime} name={item.attachment.name} className="size-4" />
  ) : null;
}

export function vaultRowMeta(item: VaultDisplayItem): string {
  // Дата в строке не нужна: окно категории уже группирует чипами дней.
  return item.type === 'document' || item.type === 'video' || item.type === 'audio'
    ? `${formatBytes(item.attachment.size)} · ${item.author.displayName}`
    : '';
}

/** Человекочитаемая подпись ссылки: домен + усечённый путь (не голый URL). */
export function linkLabel(url: string): string {
  try {
    const parsed = new URL(url);
    const label = parsed.host + parsed.pathname.replace(/\/$/, '');
    return label.length > 34 ? `${label.slice(0, 33)}…` : label;
  } catch {
    return url.length > 34 ? `${url.slice(0, 33)}…` : url;
  }
}

export function toViewerTarget(attachment: MessageAttachment) {
  return {
    fileId: attachment.fileId,
    name: attachment.name,
    mime: attachment.mime,
    size: attachment.size,
    url: attachment.url,
    previewKind: attachment.previewKind,
    pdfUrl: attachment.pdfUrl,
  };
}

export type VaultCategoryType = Exclude<VaultItemType, 'link'>;

/** Метка и пустой список категории — единые для панели и окна. */
export function vaultCategoryLabel(type: VaultItemType): string {
  return type === 'image'
    ? ui.chat.vaultImages
    : type === 'video'
      ? ui.chat.vaultVideos
      : type === 'audio'
        ? ui.chat.vaultAudios
        : type === 'document'
          ? ui.chat.vaultFiles
          : ui.chat.vaultLinks;
}

export function vaultCategoryEmpty(type: VaultItemType): string {
  return type === 'image'
    ? ui.chat.vaultImagesEmpty
    : type === 'video'
      ? ui.chat.vaultVideosEmpty
      : type === 'audio'
        ? ui.chat.vaultAudiosEmpty
        : type === 'document'
          ? ui.chat.vaultFilesEmpty
          : ui.chat.vaultLinksEmpty;
}

/** Экстрактор URL — единый Markdown-осведомлённый парсер `@nodus/contracts`
 *  (#1643, паритет с серверным `link-extractor` и счётчиком `counts.link`):
 *  категории «Избранного» строятся из карточек звёзд (текст оригинала),
 *  а не из проекции `message_links` чужой беседы. */
export function extractCardUrls(text: string): string[] {
  return extractHttpUrlsFromText(text, DEFAULT_MAX_MESSAGE_URLS);
}

/** Категория вложения карточки — клиентское зеркало vaultKindOf. */
function cardAttachmentKind(attachment: { kind: string; mime: string }) {
  if (attachment.kind === 'image') return 'image' as const;
  if (attachment.kind === 'sticker') return null;
  if (attachment.mime.startsWith('video/')) return 'video' as const;
  if (attachment.mime.startsWith('audio/')) return 'audio' as const;
  return attachment.kind === 'file' ? ('document' as const) : null;
}

/**
 * Элементы категории «Избранного» из карточек звёзд (ревизия 05.10):
 * избранное — закладки в ЧУЖИХ беседах, серверные списки витрины беседы
 * «Избранное» тут врут; карточки уже несут контекст оригинала (прыжок,
 * автор, момент для группировки по дням). Глубина = глубина списка
 * избранного (догрузка карточек — #117), мёртвые карточки — мимо.
 */
export function favoriteVaultItems(cards: FavoriteCard[], type: VaultItemType): VaultItem[] {
  const items: VaultItem[] = [];
  for (const card of cards) {
    if (card.deletedAt || card.obliterated) continue;
    const base = {
      messageId: card.messageId,
      conversationId: card.conversationId,
      threadRootId: card.threadRootId,
      author: card.author,
      createdAt: card.createdAt,
    };
    if (type === 'link') {
      for (const url of extractCardUrls(card.text))
        items.push({
          type,
          ...base,
          url,
          preview: null,
        });
      continue;
    }
    for (const attachment of card.attachments) {
      if (cardAttachmentKind(attachment) !== type) continue;
      items.push({ type, ...base, attachment });
    }
  }
  return items;
}
