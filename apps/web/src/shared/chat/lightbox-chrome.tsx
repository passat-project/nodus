import { Minus, Plus, Scan, X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';

import type { ImageZoom } from '../files/use-image-zoom.js';

/** Кнопки масштаба в группе хрома: белые ghost-значки крупнее обычных. */
const CONTROL_CLASS =
  "text-white hover:bg-white/15 hover:text-white [&_svg:not([class*='size-'])]:size-5";

/** Задержка автоскрытия боковых шевронов и нижней панели при простое мыши. */
const POINTER_CHROME_HIDE_MS = 2200;

/**
 * Половина высоты верхней панели просмотрщика (#2032): группа масштаба/крестика
 * (кнопки до `size-10` + `p-1`) при максимальном `--ui-scale: 1.25` = 60 px.
 * Верхний хром стоит `-translate-y-1/2`, поэтому центр не поднимаем выше
 * кромки панели оболочки плюс зазор — иначе кнопки уходят под панель окна.
 */
const LIGHTBOX_TOP_BAR_HALF = 30;

/** Минимальный зазор между верхней панелью оболочки и кнопками просмотрщика. */
const SHELL_PANEL_GAP = 8;

/**
 * Центр верхнего хрома просмотрщика (#2032): в браузере — прежняя середина
 * поля (7,5% экрана пополам, вердикт 25.11.2026), в десктоп-оболочке —
 * не выше видимой кромки под строкой панели окна (`shellPanel` = 40 px).
 */
export function resolveLightboxChromeTop(viewportHeight: number, shellPanel: number): number {
  const preferred = (viewportHeight * 0.075) / 2;
  if (shellPanel <= 0) return preferred;
  return Math.max(preferred, shellPanel + SHELL_PANEL_GAP + LIGHTBOX_TOP_BAR_HALF);
}

/**
 * Управление видимостью хрома медиа-просмотрщика (#1465, модель Telegram):
 * - боковые шевроны `←`/`→` (`arrowsVisible`) появляются ТОЛЬКО при реальном
 *   движении мыши и мгновенно скрываются при листании стрелками клавиатуры;
 * - нижняя панель и контролы видео (`bottomVisible`) показываются при открытии,
 *   смене кадра и движении мыши, прячутся через 2,2 с простоя (если не открыто
 *   меню действий/скорости и указатель не удерживается на панели).
 */
export function useLightboxChrome(resetKey: string | undefined) {
  const [arrowsVisible, setArrowsVisible] = useState(false);
  const [bottomVisible, setBottomVisible] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [speedOpen, setSpeedOpen] = useState(false);
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const hoverPinnedRef = useRef(false);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const scheduleHide = useCallback(() => {
    clearHideTimer();
    if (menuOpen || speedOpen || hoverPinnedRef.current) return;
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = null;
      setArrowsVisible(false);
      setBottomVisible(false);
    }, POINTER_CHROME_HIDE_MS);
  }, [clearHideTimer, menuOpen, speedOpen]);

  const pokeBottom = useCallback(() => {
    setBottomVisible(true);
    scheduleHide();
  }, [scheduleHide]);

  const hideArrows = useCallback(() => {
    setArrowsVisible(false);
  }, []);

  const pinHover = useCallback(
    (pinned: boolean) => {
      hoverPinnedRef.current = pinned;
      if (pinned) clearHideTimer();
      else scheduleHide();
    },
    [clearHideTimer, scheduleHide],
  );

  useEffect(() => {
    setBottomVisible(true);
    scheduleHide();
    return clearHideTimer;
  }, [clearHideTimer, resetKey, scheduleHide]);

  useEffect(() => {
    if (menuOpen || speedOpen) {
      clearHideTimer();
      setBottomVisible(true);
    } else {
      scheduleHide();
    }
  }, [clearHideTimer, menuOpen, scheduleHide, speedOpen]);

  const onMouseMove = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const prev = lastPointerRef.current;
      if (prev && prev.x === event.clientX && prev.y === event.clientY) return;
      lastPointerRef.current = { x: event.clientX, y: event.clientY };
      setArrowsVisible(true);
      setBottomVisible(true);
      scheduleHide();
    },
    [scheduleHide],
  );

  return {
    arrowsVisible,
    bottomVisible,
    menuOpen,
    speedOpen,
    setMenuOpen,
    setSpeedOpen,
    onMouseMove,
    pokeBottom,
    hideArrows,
    pinHover,
  };
}

/** Верхняя панель просмотрщика: масштаб (для фото) и крестик закрытия (без счётчика N / M). */
export function LightboxTopBar({
  chromeTop,
  isVideo,
  zoom,
  onClose,
}: {
  chromeTop: number;
  isVideo: boolean;
  zoom: ImageZoom;
  onClose: () => void;
}) {
  return (
    <div
      role="toolbar"
      aria-label={ui.files.zoomPanel}
      className="absolute inset-x-0 z-20 -translate-y-1/2 px-6"
      style={{ top: chromeTop }}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="flex items-center justify-end gap-3">
        <div className="flex items-center gap-1 rounded-2xl bg-black/35 p-1 pr-2 text-white backdrop-blur-sm">
          {!isVideo ? (
            <>
              <Button
                type="button"
                variant="ghost"
                size="icon-lg"
                onClick={zoom.zoomOut}
                disabled={!zoom.canZoomOut}
                aria-label={ui.files.zoomOut}
                title={ui.files.zoomOut}
                className={CONTROL_CLASS}
              >
                <Minus />
              </Button>
              <span className="w-12 text-center text-[13px] tabular-nums">{zoom.percent}%</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-lg"
                onClick={zoom.zoomIn}
                disabled={!zoom.canZoomIn}
                aria-label={ui.files.zoomIn}
                title={ui.files.zoomIn}
                className={CONTROL_CLASS}
              >
                <Plus />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-lg"
                onClick={zoom.reset}
                aria-label={ui.files.zoomFit}
                title={ui.files.zoomFit}
                className={`${CONTROL_CLASS} ml-1`}
              >
                <Scan />
              </Button>
            </>
          ) : null}
          <Button
            variant="ghost"
            size="icon-lg"
            aria-label={ui.common.close}
            title={ui.common.close}
            className="ml-1 size-10 border-white/25 bg-black/45 text-white hover:border-white/40 hover:bg-white/15 hover:text-white [&_svg:not([class*='size-'])]:size-5"
            onClick={(event) => {
              event.stopPropagation();
              onClose();
            }}
          >
            <X />
          </Button>
        </div>
      </div>
    </div>
  );
}
