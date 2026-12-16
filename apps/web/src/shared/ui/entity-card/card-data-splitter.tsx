import { useCallback, type KeyboardEvent, type PointerEvent } from 'react';
import { ui } from '@nodus/contracts';

import { useWindowPointerDrag } from '../use-window-pointer-drag.js';

/**
 * Перегородка «панель данных | области вкладок» (#746): тянется мышью с
 * императивным style.width (карточка не рендерится на каждый кадр), коммит
 * предпочтения `widths.data` на pointerup; клавиатура (стрелки 8/24 px,
 * Home/End, Enter — дефолт 340) и двойной клик — сброс. Пол — 320 px:
 * данные не сжимаются ниже (I5/research: основной контент защищён).
 * Хит-зона живёт в первых 12px ОБЛАСТЕЙ ВКЛАДОК (справа от границы): правый
 * край панели данных — её скроллбар, нависание ручки отбирало у него мышь
 * (#1366).
 */
export function CardDataSplitter({
  dataRef,
  dataW,
  min = 320,
  max,
  onCommit,
  onReset,
  onDraggingChange,
}: {
  /** Ссылка на DOM-элемент левой панели (`div` или `aside`), ширину которого меняет перегородка. */
  dataRef: { readonly current: HTMLElement | null };
  dataW: number;
  min?: number;
  max: number;
  onCommit: (width: number) => void;
  onReset: () => void;
  /** Уведомляет карточку о начале/окончании drag, чтобы снять transition на время тяги. */
  onDraggingChange?: (dragging: boolean) => void;
}) {
  const drag = useWindowPointerDrag();
  const clamp = useCallback(
    (value: number) => Math.min(Math.max(value, min), Math.max(min, max)),
    [max, min],
  );

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const el = dataRef.current;
    if (!el) return;
    const startX = event.clientX;
    const startW = el.getBoundingClientRect().width;
    let latest = startW;
    onDraggingChange?.(true);
    drag({
      onMove: (move) => {
        latest = clamp(startW + (move.clientX - startX));
        el.style.width = `${latest}px`;
        el.style.minWidth = `${latest}px`;
      },
      onEnd: () => {
        el.style.minWidth = `${min}px`;
        onDraggingChange?.(false);
        onCommit(Math.round(latest));
      },
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 24 : 8;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      onCommit(clamp(dataW - step));
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      onCommit(clamp(dataW + step));
    } else if (event.key === 'Home') {
      event.preventDefault();
      onCommit(min);
    } else if (event.key === 'End') {
      event.preventDefault();
      onCommit(clamp(max));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      onReset();
    }
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={ui.common.resizePanel}
      aria-valuenow={Math.round(dataW)}
      aria-valuemin={min}
      aria-valuemax={Math.round(Math.max(min, max))}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
      className="group absolute inset-y-0 left-full z-20 w-3 cursor-col-resize touch-none outline-none focus-visible:bg-primary/10"
      title={ui.common.resizePanel}
    >
      <span className="absolute inset-y-0 left-0 w-px -translate-x-1/2 bg-port/60 opacity-0 transition-[opacity,width,background-color] group-hover:opacity-100 group-focus-visible:w-0.5 group-focus-visible:bg-primary group-focus-visible:opacity-100" />
    </div>
  );
}
