import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { createPortal } from 'react-dom';
import type { GalleryMediaItem, MessageAttachment } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { usePortalContainer } from '@nodus/ui/lib/portal-container';
import { cn } from '@nodus/ui/lib/utils';

import { shellPanelHeight } from '../desktop/desktop-bridge.js';
import { useImageZoom } from '../files/use-image-zoom.js';
import { LightboxBottomBar } from './lightbox-bottom-bar.js';
import { LightboxTopBar, resolveLightboxChromeTop, useLightboxChrome } from './lightbox-chrome.js';
import { LightboxFrame } from './lightbox-frame.js';
import { LightboxVideoFrame } from './lightbox-video-frame.js';

/**
 * Единый просмотрщик медиа чата (#1465, модель Telegram):
 * - Фото (зум 25–400%, панорама, прогрессивный показ миниатюра → оригинал) и
 *   видео (автозапуск, `VideoControlBar`, `J`/`L` ±10 с, `K`/`Space`, `M`, `↑`/`↓`)
 *   в одной сквозной ленте;
 * - БЕЗ счётчика «N / M» и полоски миниатюр — чистый экран (решение 12.12.2026);
 * - Тонкие боковые шевроны `←`/`→` появляются ТОЛЬКО при движении мыши и
 *   автопрячутся при простое или листании с клавиатуры;
 * - Сверху справа: панель зума (для фото) + крестик (канон 25.11.2026);
 * - Снизу: автор, дата, подпись слева и меню «⋯» справа (только когда переданы
 *   `items` с контекстом сообщения; в превью перед отправкой `images` скрыто).
 */

/** Доля экрана под вписанную картинку — те же поля, что у кадра лайтбокса. */
const FIT_FACTOR = 0.85;

/** Пауза перед закрытием по клику на задник (ниже порога dblclick Windows 500 мс). */
const BACKDROP_CLOSE_DELAY = 400;

export interface ImageLightboxProps {
  /** Автономный режим (предпросмотр вложений до отправки, тесты): только картинки. */
  images?: MessageAttachment[];
  /** Сквозной режим чата (#1465): фото и видео с контекстом сообщения. */
  items?: GalleryMediaItem[];
  index: number;
  onIndex: (index: number) => void;
  onClose: () => void;
  /** Доступно ли действие «Переслать» в меню «⋯» (false в readOnly-режиме). */
  canForward?: boolean;
  /** Переход к сообщению-источнику (закрывает просмотрщик и прыгает к пузырю). */
  onGoToMessage?: (item: GalleryMediaItem) => void;
  /** Открытие штатного диалога пересылки для сообщения текущего кадра. */
  onForward?: (item: GalleryMediaItem) => void;
}

export function ImageLightbox({
  images,
  items,
  index,
  onIndex,
  onClose,
  canForward = false,
  onGoToMessage,
  onForward,
}: ImageLightboxProps) {
  // Контейнер порталов текущей вкладки/области (фоллбэк на document.body вне провайдера).
  const portalContainer = usePortalContainer();
  const boxRef = useRef<HTMLDivElement>(null);
  const total = items ? items.length : (images?.length ?? 0);
  const currentItem = items ? items[index] : undefined;
  const attachment = currentItem ? currentItem.attachment : images?.[index];
  const isVideo = currentItem?.mediaKind === 'video';

  // Зум живёт на весь лайтбокс и сбрасывается сменой кадра (resetKey).
  const zoom = useImageZoom({ fitFactor: FIT_FACTOR, resetKey: attachment?.id });
  const chrome = useLightboxChrome(attachment?.id);

  // Верхний хром закреплён на вертикальной оси TopBar внутри мягкой рамы (#2032, #2084):
  // храним итоговый `chromeTop` в state, чтобы на `resize` пересчёт срабатывал и при
  // смене только ширины окна через брейкпоинт 768 px (переключение `--ui-scale` 1 ↔ 1.25).
  const [chromeTop, setChromeTop] = useState(() =>
    typeof window === 'undefined'
      ? 0
      : resolveLightboxChromeTop(window.innerHeight, shellPanelHeight()),
  );
  useEffect(() => {
    const measure = () =>
      setChromeTop(resolveLightboxChromeTop(window.innerHeight, shellPanelHeight()));
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  // Отложенное закрытие по заднику (см. BACKDROP_CLOSE_DELAY).
  const closeTimer = useRef<number | null>(null);
  const cancelClose = () => {
    if (closeTimer.current === null) return;
    window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  useEffect(() => cancelClose, []);

  const onBackdropClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (event.detail > 1) {
      cancelClose();
      return;
    }
    if (closeTimer.current !== null) return;
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      onClose();
    }, BACKDROP_CLOSE_DELAY);
  };

  useEffect(() => {
    const restoreTo = document.activeElement as HTMLElement | null;
    boxRef.current?.focus();
    return () => {
      if (restoreTo && document.contains(restoreTo)) restoreTo.focus();
    };
  }, []);

  // Храним актуальное состояние навигации в ref и подписываемся один раз при
  // монтировании (паттерн event-handler-ref): исключает переподписки при каждом
  // движении мыши и гонку, когда стрелка нажата в том же кадре после догрузки
  // окна галереи (до выполнения пассивного useEffect).
  const keyStateRef = useRef({
    chrome,
    index,
    isVideo,
    onClose,
    onIndex,
    total,
    zoom,
  });
  keyStateRef.current = { chrome, index, isVideo, onClose, onIndex, total, zoom };

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const state = keyStateRef.current;
      if (event.key === 'Escape') {
        // При открытом выпадающем меню Esc закрывает сначала его, а не весь лайтбокс.
        if (state.chrome.menuOpen || state.chrome.speedOpen) return;
        event.stopPropagation();
        event.preventDefault();
        state.onClose();
        return;
      }
      if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
      if (state.chrome.menuOpen || state.chrome.speedOpen) return;
      // При увеличении картинки и фокусе в области стрелки отдаём панорамированию (#721).
      if (
        !state.isVideo &&
        state.zoom.canPan &&
        state.zoom.areaRef.current === document.activeElement
      ) {
        return;
      }
      // При листании с клавиатуры боковые шевроны не показываются (решение 12.12.2026).
      state.chrome.hideArrows();
      event.preventDefault();
      if (event.key === 'ArrowRight') state.onIndex(Math.min(state.index + 1, state.total - 1));
      else state.onIndex(Math.max(state.index - 1, 0));
    }
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  if (!attachment) return null;

  const navButtonClass = cn(
    'absolute top-1/2 z-20 -translate-y-1/2 rounded-full p-2 text-white/70 transition-opacity duration-200 hover:bg-white/10 hover:text-white focus-visible:opacity-100 focus-visible:pointer-events-auto focus-visible:outline-2 focus-visible:outline-white/60',
    chrome.arrowsVisible ? 'opacity-100' : 'pointer-events-none opacity-0',
  );

  return createPortal(
    <div
      ref={boxRef}
      data-slot="dialog-content"
      role="dialog"
      aria-modal="true"
      aria-label={attachment.name}
      tabIndex={-1}
      onMouseMove={chrome.onMouseMove}
      onClick={onBackdropClick}
      onDoubleClick={cancelClose}
      onPointerDown={(event) => event.stopPropagation()}
      className="pointer-events-auto fixed inset-0 z-[80] flex items-center justify-center bg-black/85 outline-none"
    >
      <LightboxTopBar chromeTop={chromeTop} isVideo={isVideo} zoom={zoom} onClose={onClose} />

      {/* Тонкие боковые шевроны: видны только при движении мыши. */}
      {index > 0 ? (
        <button
          type="button"
          aria-label={items ? ui.chat.mediaPrev : ui.chat.photoPrev}
          className={cn(navButtonClass, 'left-3')}
          onMouseEnter={() => chrome.pinHover(true)}
          onMouseLeave={() => chrome.pinHover(false)}
          onClick={(event) => {
            event.stopPropagation();
            onIndex(index - 1);
          }}
        >
          <ChevronLeft strokeWidth={1.25} className="size-9" />
        </button>
      ) : null}
      {index < total - 1 ? (
        <button
          type="button"
          aria-label={items ? ui.chat.mediaNext : ui.chat.photoNext}
          className={cn(navButtonClass, 'right-3')}
          onMouseEnter={() => chrome.pinHover(true)}
          onMouseLeave={() => chrome.pinHover(false)}
          onClick={(event) => {
            event.stopPropagation();
            onIndex(index + 1);
          }}
        >
          <ChevronRight strokeWidth={1.25} className="size-9" />
        </button>
      ) : null}

      {isVideo ? (
        <LightboxVideoFrame
          attachment={attachment}
          controlsVisible={chrome.bottomVisible}
          onSpeedOpenChange={chrome.setSpeedOpen}
          onPoke={chrome.pokeBottom}
          onPinHover={chrome.pinHover}
        />
      ) : (
        <LightboxFrame image={attachment} zoom={zoom} />
      )}

      {currentItem && onGoToMessage && onForward ? (
        <div onMouseEnter={() => chrome.pinHover(true)} onMouseLeave={() => chrome.pinHover(false)}>
          <LightboxBottomBar
            item={currentItem}
            canForward={canForward}
            visible={chrome.bottomVisible || chrome.menuOpen}
            onMenuOpenChange={chrome.setMenuOpen}
            onGoToMessage={onGoToMessage}
            onForward={onForward}
          />
        </div>
      ) : null}
    </div>,
    portalContainer ?? document.body,
  );
}
