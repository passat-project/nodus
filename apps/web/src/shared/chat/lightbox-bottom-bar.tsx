import { Copy, CornerUpRight, Download, Forward, MoreVertical } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { GalleryMediaItem } from '@nodus/contracts';
import { stripRichTextToPlain, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { cn } from '@nodus/ui/lib/utils';
import { toast } from 'sonner';

import {
  copyMediaImageToClipboard,
  formatMediaTimestamp,
  triggerMediaDownload,
} from './lightbox-media-actions.js';

/**
 * Нижняя панель медиа-просмотрщика чата (#1465, модель Telegram):
 * - снизу слева: автор, дата/время и компактная подпись сообщения (если есть)
 *   на чёрной полупрозрачной плашке `bg-black/75` (единой с `VideoControlBar`);
 * - снизу справа: компактные вертикальные три точки «⋮» без фоновой заливки;
 *   при наведении мыши (как в Telegram) или клике меню действий раскрывается
 *   прямо поверх нижнего правого угла внутри слоя `z-[80]` в том же чёрном стиле;
 * - при открытом видео центральная зона `bottom-4` остаётся свободной под
 *   закреплённую панель управления `VideoControlBar`.
 */

/** Задержка закрытия меню при уходе курсора (мягкий выход без мигания). */
const HOVER_CLOSE_MS = 140;

/** Стиль строки меню действий (единая грамматика с `VideoSpeedMenu`). */
const MENU_ITEM_CLASS =
  'flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-sm text-neutral-100 transition-colors hover:bg-white/10 focus-visible:bg-white/10 focus-visible:outline-none [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-neutral-300';

export function LightboxBottomBar({
  item,
  canForward,
  visible,
  onMenuOpenChange,
  onGoToMessage,
  onForward,
}: {
  item: GalleryMediaItem;
  /** Показывать ли пункт «Переслать» (false для readOnly-читателя без членства). */
  canForward: boolean;
  /** Видимость хрома (при открытом меню панель всегда видна). */
  visible: boolean;
  onMenuOpenChange: (open: boolean) => void;
  onGoToMessage: (item: GalleryMediaItem) => void;
  onForward: (item: GalleryMediaItem) => void;
}) {
  const [open, setOpen] = useState(false);
  const menuWrapRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | null>(null);
  // Метка открытия наведением: быстрый клик сразу после hover не должен тут же закрыть меню.
  const openedByHoverRef = useRef(false);

  const cancelCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const setOpenState = useCallback(
    (next: boolean, viaHover = false) => {
      cancelCloseTimer();
      openedByHoverRef.current = next && viaHover;
      setOpen(next);
      onMenuOpenChange(next);
    },
    [cancelCloseTimer, onMenuOpenChange],
  );

  // Очищаем таймер закрытия при размонтировании.
  useEffect(() => cancelCloseTimer, [cancelCloseTimer]);

  // Закрываем меню при смене кадра.
  useEffect(() => {
    setOpenState(false);
  }, [item.id, setOpenState]);

  // Закрытие меню по клику вне меню и по клавише Escape (без закрытия всего лайтбокса).
  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (menuWrapRef.current?.contains(event.target as Node)) return;
      setOpenState(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      event.preventDefault();
      setOpenState(false);
    }
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, setOpenState]);

  const downloadUrl = item.attachment.url ?? item.attachment.thumbnailUrl ?? '';
  const plainCaption = item.caption.trim()
    ? item.textFormat === 'markdown'
      ? stripRichTextToPlain(item.caption).trim()
      : item.caption.trim()
    : '';
  const canCopyImage =
    item.mediaKind === 'image' &&
    Boolean(downloadUrl) &&
    typeof ClipboardItem !== 'undefined' &&
    Boolean(navigator.clipboard?.write);

  const handleCopyImage = () => {
    setOpenState(false);
    if (!downloadUrl) return;
    void copyMediaImageToClipboard(downloadUrl)
      .then(() => toast.success(ui.chat.mediaCopyImageDone))
      .catch(() => toast.error(ui.chat.mediaCopyImageFailed));
  };

  return (
    <div
      className={cn(
        'pointer-events-none absolute inset-x-0 bottom-0 z-20 flex items-end justify-between gap-4 px-6 pb-4 transition-opacity duration-200',
        visible ? 'opacity-100' : 'opacity-0',
      )}
    >
      {/* Левая часть: автор, время и подпись. Тот же чёрный стиль, что у VideoControlBar. */}
      <div
        className={cn(
          'pointer-events-auto rounded-xl border border-white/10 bg-black/75 px-3 py-2 text-white backdrop-blur-md',
          item.mediaKind === 'video'
            ? 'max-w-[min(22rem,max(12rem,calc(50vw-14rem)))]'
            : 'max-w-[min(42rem,calc(100vw-8rem))]',
        )}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs">
          <span className="font-medium text-white">{item.author.displayName}</span>
          <span className="font-mono text-[11px] text-white/65 tabular-nums">
            {formatMediaTimestamp(item.createdAt)}
          </span>
        </div>
        {plainCaption ? (
          <p className="mt-1 max-h-20 overflow-y-auto whitespace-pre-wrap break-words text-xs leading-snug text-white/90">
            {plainCaption}
          </p>
        ) : null}
      </div>

      {/* Правая часть: компактные вертикальные «⋮» без фоновой заливки; при наведении
          или клике меню аккуратно накрывает нижний правый угол (модель Telegram). */}
      <div
        ref={menuWrapRef}
        className="pointer-events-auto relative shrink-0"
        onClick={(event) => event.stopPropagation()}
        onMouseEnter={() => {
          if (!open) setOpenState(true, true);
          else cancelCloseTimer();
        }}
        onMouseLeave={() => {
          cancelCloseTimer();
          closeTimerRef.current = window.setTimeout(() => setOpenState(false), HOVER_CLOSE_MS);
        }}
      >
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={ui.chat.mediaActions}
          aria-haspopup="menu"
          aria-expanded={open}
          title={ui.chat.mediaActions}
          onClick={() => {
            if (open && openedByHoverRef.current) {
              openedByHoverRef.current = false;
              return;
            }
            setOpenState(!open);
          }}
          className="size-8 rounded-lg bg-transparent text-white/75 hover:bg-transparent hover:text-white focus-visible:ring-white/40 [&_svg:not([class*='size-'])]:size-4"
        >
          <MoreVertical />
        </Button>

        {open ? (
          <div
            role="menu"
            aria-label={ui.chat.mediaActions}
            className="absolute right-0 bottom-0 z-30 flex w-56 flex-col gap-0.5 rounded-xl border border-white/10 bg-neutral-950/95 p-1.5 text-neutral-100 shadow-xl backdrop-blur-md"
          >
            {item.conversationId && item.messageId ? (
              <button
                type="button"
                role="menuitem"
                className={MENU_ITEM_CLASS}
                onClick={() => {
                  setOpenState(false);
                  onGoToMessage(item);
                }}
              >
                <CornerUpRight />
                <span>{ui.chat.mediaGoToMessage}</span>
              </button>
            ) : null}
            {canForward ? (
              <button
                type="button"
                role="menuitem"
                className={MENU_ITEM_CLASS}
                onClick={() => {
                  setOpenState(false);
                  onForward(item);
                }}
              >
                <Forward />
                <span>{ui.chat.menu.forward}</span>
              </button>
            ) : null}
            {downloadUrl ? (
              <button
                type="button"
                role="menuitem"
                className={MENU_ITEM_CLASS}
                onClick={() => {
                  setOpenState(false);
                  triggerMediaDownload(downloadUrl, item.attachment.name);
                }}
              >
                <Download />
                <span>{ui.chat.mediaSaveAs}</span>
              </button>
            ) : null}
            {canCopyImage ? (
              <button
                type="button"
                role="menuitem"
                className={MENU_ITEM_CLASS}
                onClick={handleCopyImage}
              >
                <Copy />
                <span>{ui.chat.mediaCopyImage}</span>
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
