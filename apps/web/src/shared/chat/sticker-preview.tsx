import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { usePortalContainer } from '@nodus/ui/lib/portal-container';

import { StickerGlyph } from './sticker-glyph.js';

/** Удержание до предпросмотра: короче — обычный клик-отправка. */
export const STICKER_HOLD_MS = 350;

export interface PreviewSticker {
  url: string;
  mime: string;
  emojis: readonly string[];
}

export type StickerPreviewBind = (sticker: PreviewSticker) => {
  onPointerDown: (event: PointerEvent<HTMLElement>) => void;
  onPointerEnter: () => void;
  onClickCapture: (event: MouseEvent<HTMLElement>) => void;
};

/**
 * Предпросмотр стикера при зажатии (#1095, модель Telegram Desktop): зажал
 * дольше STICKER_HOLD_MS — стикер крупно по центру экрана; не отпуская,
 * ведёшь по другим стикерам — предпросмотр переключается; отпустил —
 * закрывается БЕЗ отправки (клик после предпросмотра гасится). Короткий
 * клик отправляет как раньше. Esc закрывает.
 */
export function useStickerPreview(): { sticker: PreviewSticker | null; bind: StickerPreviewBind } {
  const [sticker, setSticker] = useState<PreviewSticker | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const holding = useRef(false);
  const shown = useRef(false);

  useEffect(() => {
    const release = () => {
      window.clearTimeout(timer.current);
      holding.current = false;
      setSticker(null);
    };
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    return () => {
      window.clearTimeout(timer.current);
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
    };
  }, []);

  useEffect(() => {
    if (!sticker) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSticker(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sticker]);

  const bind: StickerPreviewBind = (next) => ({
    onPointerDown: (event) => {
      if (event.button !== 0) return;
      holding.current = true;
      shown.current = false;
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        if (!holding.current) return;
        shown.current = true;
        setSticker(next);
      }, STICKER_HOLD_MS);
    },
    onPointerEnter: () => {
      if (holding.current && shown.current) setSticker(next);
    },
    onClickCapture: (event) => {
      if (!shown.current) return;
      shown.current = false;
      event.preventDefault();
      event.stopPropagation();
    },
  });

  return { sticker, bind };
}

/** Крупный стикер по центру поверх затемнения. Слой прозрачен для указателя —
 *  ячейки под ним продолжают ловить наведение (переключение предпросмотра);
 *  z выше портала медиа-пикера (z-70). */
export function StickerPreviewOverlay({ sticker }: { sticker: PreviewSticker | null }) {
  // Контейнер порталов текущей области вызываем до раннего return (Rules of Hooks).
  const portalContainer = usePortalContainer();
  if (!sticker) return null;
  return createPortal(
    <div
      aria-hidden
      data-slot="sticker-preview"
      className="pointer-events-none fixed inset-0 z-[80] flex items-center justify-center bg-background/60 backdrop-blur-[2px]"
    >
      <div className="flex flex-col items-center gap-3">
        <StickerGlyph
          url={sticker.url}
          mime={sticker.mime}
          className="size-64 object-contain drop-shadow-xl"
        />
        {sticker.emojis.length > 0 ? (
          <span className="text-2xl leading-none">{sticker.emojis.join(' ')}</span>
        ) : null}
      </div>
    </div>,
    portalContainer ?? document.body,
  );
}
