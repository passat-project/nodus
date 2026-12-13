import { useEffect, useRef, useState, type PointerEvent } from 'react';

export interface DayRange {
  from: string;
  to: string;
}
type Selection = { anchor: string; head: string; moved: boolean };

const ordered = ({ anchor, head }: Selection): DayRange =>
  anchor <= head ? { from: anchor, to: head } : { from: head, to: anchor };

/**
 * Протяжка по дням в представлении «Месяц»: непрерывный диапазон дат от дня нажатия
 * до дня под курсором, в любую сторону и через границы недель. Обычный клик жестом не считается.
 */
export function useMonthRange(onSelect: (range: DayRange) => void) {
  const [selection, setSelection] = useState<Selection | null>(null);
  const [active, setActive] = useState(false);
  const live = useRef<Selection | null>(null);
  const dispose = useRef<(() => void) | null>(null);
  const suppress = useRef(false);
  const suppressTimer = useRef<number | null>(null);
  const clearSuppressTimer = () => {
    if (suppressTimer.current !== null) {
      window.clearTimeout(suppressTimer.current);
      suppressTimer.current = null;
    }
  };
  useEffect(
    () => () => {
      dispose.current?.();
      clearSuppressTimer();
    },
    [],
  );

  function start(event: PointerEvent<HTMLElement>, date: string) {
    clearSuppressTimer();
    suppress.current = false;
    if (event.button !== 0 || event.pointerType === 'touch') return;
    dispose.current?.();
    const controller = new AbortController();
    dispose.current = () => controller.abort();
    const options = { signal: controller.signal };
    const { pointerId } = event;
    live.current = { anchor: date, head: date, moved: false };
    setActive(true);
    function cancel() {
      controller.abort();
      live.current = null;
      setSelection(null);
      setActive(false);
    }
    window.addEventListener(
      'pointerup',
      (e) => {
        if (e.pointerId !== pointerId) return;
        const done = live.current;
        cancel();
        if (!done?.moved) return;
        suppress.current = true;
        // Снимаем флаг в следующем тике, если кнопку отпустили за пределами сетки месяца.
        suppressTimer.current = window.setTimeout(() => {
          suppress.current = false;
          suppressTimer.current = null;
        }, 0);
        onSelect(ordered(done));
      },
      options,
    );
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key === 'Escape') cancel();
      },
      options,
    );
    window.addEventListener('pointercancel', cancel, options);
    window.addEventListener('blur', cancel, options);
  }

  return {
    start,
    enter: (date: string) => {
      const current = live.current;
      if (!current || current.head === date) return;
      live.current = { anchor: current.anchor, head: date, moved: true };
      setSelection(live.current);
    },
    /** Кнопка зажата: записи поверх ячеек пропускают указатель, чтобы день под ним выделялся. */
    active,
    range: selection ? ordered(selection) : null,
    head: selection?.head ?? null,
    consumeClick: () => {
      const result = suppress.current;
      suppress.current = false;
      return result;
    },
  };
}
