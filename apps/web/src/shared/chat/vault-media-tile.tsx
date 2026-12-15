import { MessagesSquare } from 'lucide-react';
import type { VaultItem } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { formatVideoDuration } from '../lib/format.js';
import { VideoPlayGlyph } from './video-play-glyph.js';

/** Элемент витрины на клиенте: серверный VaultItem или вложение карточки сущности (без messageId, #495). */
export type VaultDisplayItem =
  | VaultItem
  | (Omit<
      Extract<VaultItem, { type: 'image' | 'video' | 'audio' | 'document' }>,
      'messageId' | 'conversationId'
    > & {
      messageId: string | null;
      conversationId: string | null;
    });

/** Плитка медиа-сетки витрины (#211): квадратное превью (aspect-square, object-cover),
 *  имя и контекст источника (автор · дата); hover-кнопка «показать в чате» скрыта для файлов карточки. */
export function MediaTile({
  name,
  meta,
  src,
  isVideo = false,
  durationMs = null,
  onOpen,
  onJump,
}: {
  name: string;
  meta: string;
  src: string | undefined;
  /** Видео-плитка (#250): play-значок и бейдж длительности на постере. */
  isVideo?: boolean;
  durationMs?: number | null;
  onOpen: () => void;
  /** Переход к сообщению в чате; отсутствует у файлов самой сущности (#495). */
  onJump?: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={name}
      title={name}
      className="group relative flex flex-col gap-1 text-left"
    >
      <span className="relative block aspect-square w-full overflow-hidden rounded-lg bg-muted/60">
        {src ? (
          <img
            src={src}
            alt=""
            loading="lazy"
            decoding="async"
            className="absolute inset-0 size-full object-cover transition-opacity duration-200 group-hover:opacity-90"
          />
        ) : isVideo ? (
          <span className="absolute inset-0 bg-black/60" />
        ) : null}
        {isVideo ? (
          <>
            <span className="pointer-events-none absolute inset-0 m-auto grid size-8 place-items-center rounded-full border border-white/20 bg-black/50 text-white">
              <VideoPlayGlyph className="size-4" />
            </span>
            {durationMs !== null ? (
              <span className="pointer-events-none absolute right-1 bottom-1 rounded border border-white/10 bg-black/60 px-1 py-px font-mono text-label-xs text-white tabular-nums">
                {formatVideoDuration(durationMs)}
              </span>
            ) : null}
          </>
        ) : null}
        {onJump ? (
          <span
            role="button"
            tabIndex={0}
            aria-label={ui.chat.showInChat}
            title={ui.chat.showInChat}
            onClick={(event) => {
              event.stopPropagation();
              onJump();
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.stopPropagation();
                event.preventDefault();
                onJump();
              }
            }}
            className="absolute right-1 top-1 rounded-md bg-background/85 p-1 text-muted-foreground opacity-0 backdrop-blur-sm transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
          >
            <MessagesSquare className="size-4" strokeWidth={1.75} />
          </span>
        ) : null}
      </span>
      <span className="truncate text-xs text-foreground/90">{name}</span>
      <span className="truncate text-label-xs text-muted-foreground tabular-nums">{meta}</span>
    </button>
  );
}
