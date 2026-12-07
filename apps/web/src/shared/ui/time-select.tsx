import { ChevronDown, ChevronUp } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';
import { cn } from '@nodus/ui/lib/utils';

import { useIsMobile } from '../lib/use-mobile.js';
import { AdaptiveSheet } from './adaptive-sheet.js';
import { stepTimeOption } from './date-time-grid.js';

/** Шаг прокрутки списка по клику/удержанию стрелки (три строки по 28 px). */
const SCROLL_STEP_PX = 84;
const HOLD_SCROLL_MS = 90;

/**
 * Компактный выбор часов или минут в подвале `DateTimePicker` (#1100):
 * - на десктопе — узкий выпадающий список со стрелками прокрутки и колесом мыши;
 * - на телефоне (`< 768px`, #1283) — вложенная полноширинная шторка с 4-колоночной
 *   сеткой крупных кнопок `h-12` (выбор в один тап без двойного затемнения).
 */
export function TimeSelect({
  value,
  options,
  label,
  onChange,
}: {
  value: string;
  options: readonly string[];
  label: string;
  onChange: (next: string) => void;
}) {
  const isMobile = useIsMobile();
  const [open, setOpen] = useState(false);
  const [canUp, setCanUp] = useState(false);
  const [canDown, setCanDown] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<HTMLButtonElement>(null);
  const holdTimerRef = useRef<number | undefined>(undefined);
  const latestRef = useRef({ value, options, onChange });
  latestRef.current = { value, options, onChange };

  // Нативный слушатель с `{ passive: false }`: React 19 регистрирует проп
  // `onWheel` пассивно, из-за чего `preventDefault()` игнорируется (#1100).
  useEffect(() => {
    const el = triggerRef.current;
    if (!el || isMobile) return;
    const handleWheel = (event: WheelEvent) => {
      if (event.deltaY === 0) return;
      event.preventDefault();
      const { value: cur, options: opts, onChange: emit } = latestRef.current;
      emit(stepTimeOption(opts, cur, event.deltaY < 0 ? 1 : -1));
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, [isMobile]);

  const syncScrollBounds = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    setCanUp(el.scrollTop > 1);
    setCanDown(el.scrollTop + el.clientHeight < el.scrollHeight - 1);
  }, []);

  const stopHoldScroll = useCallback(() => {
    window.clearInterval(holdTimerRef.current);
    holdTimerRef.current = undefined;
  }, []);

  useEffect(() => stopHoldScroll, [stopHoldScroll]);

  useEffect(() => {
    if (!open || isMobile) {
      stopHoldScroll();
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      selectedRef.current?.scrollIntoView?.({ block: 'center' });
      syncScrollBounds();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [isMobile, open, syncScrollBounds, stopHoldScroll]);

  function scrollStep(direction: -1 | 1) {
    const el = listRef.current;
    if (!el) return;
    el.scrollTop += direction * SCROLL_STEP_PX;
    syncScrollBounds();
  }

  function startHoldScroll(direction: -1 | 1) {
    stopHoldScroll();
    holdTimerRef.current = window.setInterval(() => scrollStep(direction), HOLD_SCROLL_MS);
  }

  if (isMobile) {
    return (
      <>
        <button
          ref={triggerRef}
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-label={label}
          onClick={() => setOpen(true)}
          className="flex h-11 min-w-18 items-center justify-between gap-1.5 rounded-xl border border-input bg-transparent px-3 text-base font-medium tabular-nums active:bg-accent"
        >
          <span>{value}</span>
          <ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        </button>
        <AdaptiveSheet open={open} onOpenChange={setOpen} title={label} overlay={false}>
          <div role="listbox" aria-label={label} className="grid grid-cols-4 gap-2 p-4">
            {options.map((item) => {
              const selected = item === value;
              return (
                <button
                  key={item}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => {
                    onChange(item);
                    setOpen(false);
                  }}
                  className={cn(
                    'flex h-12 items-center justify-center rounded-xl border text-base font-medium tabular-nums transition-colors active:bg-accent',
                    selected
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-card text-foreground',
                  )}
                >
                  {item}
                </button>
              );
            })}
          </div>
        </AdaptiveSheet>
      </>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-label={label}
          onKeyDown={(event) => {
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              onChange(stepTimeOption(options, value, -1));
            } else if (event.key === 'ArrowDown') {
              event.preventDefault();
              onChange(stepTimeOption(options, value, 1));
            }
          }}
          className="flex h-7 w-16 items-center justify-between gap-1 rounded-lg border border-input bg-transparent px-2 text-sm tabular-nums transition-colors outline-none select-none hover:bg-accent/40 focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/30 dark:bg-input/30 dark:hover:bg-input/50"
        >
          <span>{value}</span>
          <ChevronDown className="size-3 shrink-0 text-muted-foreground opacity-60" aria-hidden />
        </button>
      </PopoverTrigger>
      {/* Ширина выпадашки строго совпадает с чипом времени; стрелки прокрутки
          фиксированы сверху и снизу (h-5) и не исчезают на краях (#1100). */}
      <PopoverContent
        align="start"
        sideOffset={4}
        data-slot="time-select-content"
        className="flex w-(--radix-popover-trigger-width) min-w-0 flex-col overflow-hidden rounded-xl p-0"
      >
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          data-slot="time-scroll-up"
          disabled={!canUp}
          onClick={() => scrollStep(-1)}
          onPointerDown={() => startHoldScroll(-1)}
          onPointerUp={stopHoldScroll}
          onPointerLeave={stopHoldScroll}
          onPointerCancel={stopHoldScroll}
          className={cn(
            'flex h-5 w-full shrink-0 items-center justify-center border-b border-border/40 text-muted-foreground transition-colors',
            canUp ? 'hover:bg-accent hover:text-foreground' : 'pointer-events-none opacity-25',
          )}
        >
          <ChevronUp className="size-3" strokeWidth={1.75} />
        </button>
        <div
          ref={listRef}
          role="listbox"
          aria-label={label}
          data-no-scrollbar
          onScroll={syncScrollBounds}
          className="flex max-h-36 flex-col gap-0.5 overflow-y-auto p-1"
        >
          {options.map((item) => {
            const selected = item === value;
            return (
              <button
                key={item}
                ref={selected ? selectedRef : undefined}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => {
                  onChange(item);
                  setOpen(false);
                }}
                className={cn(
                  'flex h-7 w-full shrink-0 items-center justify-center rounded-md px-2 text-sm tabular-nums transition-colors hover:bg-accent hover:text-accent-foreground',
                  selected && 'bg-accent font-medium text-accent-foreground',
                )}
              >
                {item}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          data-slot="time-scroll-down"
          disabled={!canDown}
          onClick={() => scrollStep(1)}
          onPointerDown={() => startHoldScroll(1)}
          onPointerUp={stopHoldScroll}
          onPointerLeave={stopHoldScroll}
          onPointerCancel={stopHoldScroll}
          className={cn(
            'flex h-5 w-full shrink-0 items-center justify-center border-t border-border/40 text-muted-foreground transition-colors',
            canDown ? 'hover:bg-accent hover:text-foreground' : 'pointer-events-none opacity-25',
          )}
        >
          <ChevronDown className="size-3" strokeWidth={1.75} />
        </button>
      </PopoverContent>
    </Popover>
  );
}
