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
import { cn } from '@nodus/ui/lib/utils';

import type { ImageZoom } from '../files/use-image-zoom.js';
import { getUiScale } from '../ui/ui-scale.js';

/** Кнопки масштаба в группе хрома: белые ghost-значки с концентрическим скруглением пилюли. */
const CONTROL_CLASS =
  "rounded-xl text-white hover:bg-white/15 hover:text-white [&_svg:not([class*='size-'])]:size-5";

/** Задержка автоскрытия боковых шевронов и нижней панели при простое мыши. */
const POINTER_CHROME_HIDE_MS = 2200;

/**
 * Внешний верхний отступ главного плавающего окна (`data-soft-frame`, `mt-2` = 0.5rem = 8 дизайн-px).
 */
const SOFT_FRAME_TOP_DESIGN_PX = 8;

/**
 * Половина высоты полосы топбара (`h-14` = 3.5rem = 56 дизайн-px → 28 дизайн-px).
 * Пилюля верхнего хрома (`size-10` + `p-1` = 48 дизайн-px, половина 24 дизайн-px)
 * садится по вертикальной оси `TopBar` внутри мягкой рамы: зазор до верхней
 * кромки главного окна и до линии шапки одинаков (по 4 дизайн-px = 5 px при
 * `--ui-scale: 1.25`), поэтому фон островка не выпирает за контур окна (#2084).
 */
const TOP_BAR_AXIS_DESIGN_PX = 28;

/**
 * Центр верхнего хрома просмотрщика (#2032, #2084): предпочтительная середина
 * верхнего поля кадра (7,5% экрана пополам), но не выше вертикальной оси `TopBar`
 * внутри главного плавающего окна (`shellPanel + (8 + 28) * uiScale`):
 * при `--ui-scale: 1.25` — не выше `85 px` в десктоп-оболочке (верх пилюли `55 px`
 * против `50 px` кромки рамы) и `45 px` в браузере (верх `15 px` против `10 px` рамы).
 */
export function resolveLightboxChromeTop(
  viewportHeight: number,
  shellPanel: number,
  uiScale = getUiScale(),
): number {
  const preferred = (viewportHeight * 0.075) / 2;
  const minTop = shellPanel + (SOFT_FRAME_TOP_DESIGN_PX + TOP_BAR_AXIS_DESIGN_PX) * uiScale;
  return Math.max(preferred, minTop);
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
        <div className="flex items-center gap-1 rounded-2xl bg-black/35 p-1 text-white backdrop-blur-sm">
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
            className={cn(
              "size-10 rounded-xl border-white/25 bg-black/45 text-white hover:border-white/40 hover:bg-white/15 hover:text-white [&_svg:not([class*='size-'])]:size-5",
              !isVideo && 'ml-1',
            )}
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
