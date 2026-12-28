import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { ui } from '@nodus/contracts';
import { cn } from '@nodus/ui/lib/utils';

import { registerModalLayer } from '../../../shared/attention/modal-layers.js';
import { safeLocalSet } from '../../../shared/lib/safe-storage.js';

import { useCircuitAxisY } from '../../../app/shell/use-circuit-axis.js';
import {
  DRAWER_DURATION_MS,
  DRAWER_OVERLAY_TRANSITION,
} from '../../../shared/ui/panel/drawer-motion.js';
import { useElementWidth } from '../../../shared/ui/use-element-width.js';
import { uiPx } from '../../../shared/ui/ui-scale.js';
import { inputModality } from '../../../shared/lib/input-modality.js';
import { hasOpenPopperLayer } from '../../../shared/lib/overlay-layers.js';
import { useIsMobile } from '../../../shared/lib/use-mobile.js';
import {
  ASSISTANT_W_KEY,
  assistantLiveBounds,
  useAssistantStore,
} from '../model/assistant-store.js';
import { useAssistantEnabled } from '../model/use-assistant-enabled.js';
import { AssistantBody } from './assistant-body.js';

/** Окно ассистента — ПЛАВАЮЩИЙ ЛИСТ поверх правой части нашего окна,
 *  ВНУТРИ мягкой рамы НИЖЕ топбара (верх на оси контура, вердикт владельца
 *  16.11.2026): слева скругления 18px, вертикального hairline нет; низ и
 *  правый край в край рамы без зазоров — её скругления обрезают правые углы
 *  окна (плавный силуэт у кнопки агента); направленная тень slider-shadow
 *  (только светлая тема), тон bg-card — язык слайдеров. Шапка остаётся
 *  доступной (тема переключается во время диалога). Структуру окна НЕ
 *  двигает; ширина тянется левой границей с памятью и клампится живыми
 *  пределами рамы. Выезд справа налево — шириной СУЩЕСТВУЮЩЕЙ обёртки
 *  (закон выдвижных поверхностей: первое открытие после Ctrl+R плавное);
 *  контент монтируется после оседания выезда и остаётся (скролл/черновик целы). */
export function AssistantPanel() {
  const isMobile = useIsMobile();
  const enabled = useAssistantEnabled();
  const open = useAssistantStore((s) => s.open);
  const width = useAssistantStore((s) => s.width);
  const dragging = useAssistantStore((s) => s.dragging);
  // Контент монтируется ПОСЛЕ оседания выезда (канон слайдеров: тяжёлое
  // дерево не платит в кадрах width-анимации): лист выезжает пустым,
  // контент проявляется fade-in; дальше остаётся (скролл/черновик целы).
  const [ready, setReady] = useState(false);
  const paneRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLElement | null>(null);

  // Рама — позиционированный предок (relative в шелле): якорь и обрезка.
  useLayoutEffect(() => {
    frameRef.current = paneRef.current?.parentElement ?? null;
  });
  const frameW = useElementWidth(frameRef);
  const { min: minW, max: maxW } = assistantLiveBounds(frameW);
  const effWidth = Math.min(Math.max(width, minW), maxW);

  // Верх окна — НА живой оси контура (замечание владельца 17.11.2026): в шелле
  // это низ топбара, под фулскрин-карточкой мессенджера — низ её хедера, поэтому
  // нижняя линия шапки ассистента совпадает с разделителем карточки мессенджера,
  // а линия графа ложится поверх верхнего бордюра. Ось viewport-Y переводим в
  // координату рамы (позиционированный предок); до первого замера — калибр
  // топбара uiPx(56), он же ось шелла.
  const axisY = useCircuitAxisY();
  const frameTop = frameRef.current?.getBoundingClientRect().top ?? 0;
  const top = axisY !== null ? Math.max(0, axisY - frameTop) : uiPx(56);

  // Возврат фокуса на триггер при закрытии — только клавиатурному пользователю
  // (канон SliderPanel/input-modality): иначе focus-visible рамка на кнопке.
  const triggerRef = useRef<HTMLElement | null>(null);
  const openedViaRef = useRef<'mouse' | 'keyboard'>('mouse');
  useEffect(() => {
    if (open) {
      openedViaRef.current = inputModality();
      triggerRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    } else if (openedViaRef.current === 'keyboard') {
      triggerRef.current?.focus();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // На телефоне ассистент открывается полноэкранным оверлеем без десктопной
    // width-анимации — монтируем тело сразу, без 300ms пустого экрана (#1283).
    if (isMobile) {
      setReady(true);
      return;
    }
    // Контент монтируется после кадра ширины — ВСЕГДА (#1035): системное
    // «уменьшить движение» портал не гасит, поведение как в оболочке.
    const t = window.setTimeout(() => setReady(true), DRAWER_DURATION_MS + 10);
    return () => window.clearTimeout(t);
  }, [isMobile, open]);

  // Esc гасит окно ассистента РАНЬШЕ карточек стека (окно поверх них):
  // preventDefault отфильтровывает слушатель SliderPanel; открытый поповер
  // пикера сессий Esc закрывает сам (Radix) — окно не трогаем.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (hasOpenPopperLayer()) return;
      event.preventDefault();
      useAssistantStore.getState().setOpen(false);
    };
    // CAPTURE: раньше bubble-слушателей SliderPanel (карточка смонтирована
    // раньше и иначе закрывалась бы вместе с окном).
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);

  function onDividerDown(event: PointerEvent<HTMLDivElement>) {
    event.preventDefault();
    const store = useAssistantStore.getState();
    const startX = event.clientX;
    const startW = store.width;
    let latest = startW;
    let raf = 0;
    store.setDragging(true);
    const onMove = (ev: globalThis.PointerEvent) => {
      const bounds = assistantLiveBounds(frameRef.current?.offsetWidth ?? 0);
      latest = Math.min(Math.max(startW + (startX - ev.clientX), bounds.min), bounds.max);
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        useAssistantStore.getState().setWidth(latest);
      });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (raf) cancelAnimationFrame(raf);
      const s = useAssistantStore.getState();
      s.setDragging(false);
      s.setWidth(latest);
      safeLocalSet(ASSISTANT_W_KEY, String(latest));
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  // Пока панель ИИ-ассистента открыта поверх рабочей области, чат под ней не
  // должен молча прочитывать входящие и глушить попапы (#1516).
  useEffect(() => {
    if (!enabled || !open || !paneRef.current) return;
    return registerModalLayer(paneRef.current);
  }, [enabled, open]);

  if (!enabled) return null;

  return (
    <div
      ref={paneRef}
      role="complementary"
      aria-label={ui.assistant.title}
      aria-hidden={!open || undefined}
      className={cn(
        isMobile
          ? cn(
              // Отдельное плавающее окно «Nodus» (#1283): тот же парящий силуэт островка
              // (`bg-card`, `rounded-[18px]`, `frame-shadow` в светлой и тонкий контур в тёмной
              // теме) ровно над нижним меню (или над клавиатурой при вводе).
              'frame-shadow fixed inset-x-2 top-[max(env(safe-area-inset-top,0px),8px)] bottom-[calc(var(--mobile-nav-h,0px)+6px)] z-[65] flex flex-col overflow-hidden rounded-[18px] bg-card transition-[opacity,transform] duration-220 ease-[cubic-bezier(0.22,1,0.36,1)] dark:ring-1 dark:ring-border/80',
              open
                ? 'visible translate-y-0 opacity-100'
                : 'pointer-events-none invisible translate-y-3 opacity-0',
            )
          : cn(
              'slider-shadow absolute right-0 bottom-0 z-[60] overflow-hidden rounded-tl-2xl rounded-bl-2xl rounded-br-2xl border border-(--assistant-edge) bg-card',
              !dragging && DRAWER_OVERLAY_TRANSITION,
              open ? 'pointer-events-auto visible' : 'pointer-events-none invisible w-0',
            ),
      )}
      style={isMobile ? undefined : { width: open ? effWidth : 0, top }}
    >
      {ready || (isMobile && open) ? (
        <div
          className={cn('flex h-full flex-col', !isMobile && 'content-fade')}
          style={isMobile ? { width: '100%' } : { width: effWidth }}
        >
          <AssistantBody />
        </div>
      ) : null}
      {open && !isMobile ? (
        // Ручка ресайза — НЕВИДИМЫЙ оверлей w-3 целиком внутри панели
        // (канон перегородок карточек): никакой толстой цветной полосы;
        // курсор col-resize — единственная подсказка.
        <div
          onPointerDown={onDividerDown}
          title={ui.assistant.resizeHint}
          className="absolute inset-y-0 left-0 z-10 w-3 cursor-col-resize"
        />
      ) : null}
    </div>
  );
}
