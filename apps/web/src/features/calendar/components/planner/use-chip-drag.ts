import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { MeetingInterval } from '@nodus/contracts';

import { dragPeriod, type AvailabilityScale, type ChipEdge } from '../../lib/availability-scale.js';

/**
 * Перетаскивание чипа времени по шкале занятости. Шкала на время жеста замирает:
 * иначе при выходе встречи из раннего или позднего часа окно сжималось бы прямо под курсором.
 */
export function useChipDrag(
  scale: AvailabilityScale,
  period: MeetingInterval,
  onChange: (next: MeetingInterval) => void,
) {
  const [frozen, setFrozen] = useState<AvailabilityScale | null>(null);
  const dispose = useRef<(() => void) | null>(null);
  useEffect(() => () => dispose.current?.(), []);

  function start(event: PointerEvent<HTMLElement>, edge: ChipEdge) {
    const track = event.currentTarget.closest<HTMLElement>('[data-planner-track]');
    const width = track?.getBoundingClientRect().width;
    if (event.button !== 0 || !scale.step || !width) return;
    event.preventDefault();
    event.stopPropagation();
    dispose.current?.();
    const controller = new AbortController();
    dispose.current = () => controller.abort();
    const options = { signal: controller.signal };
    const { clientX, pointerId } = event;
    const base = { startsAt: period.startsAt, endsAt: period.endsAt };
    let last = base;
    setFrozen(scale);
    function finish() {
      controller.abort();
      setFrozen(null);
    }
    window.addEventListener(
      'pointermove',
      (e) => {
        if (e.pointerId !== pointerId) return;
        const next = dragPeriod(scale, base, edge, ((e.clientX - clientX) / width) * scale.span);
        if (next.startsAt === last.startsAt && next.endsAt === last.endsAt) return;
        last = next;
        onChange(next);
      },
      options,
    );
    window.addEventListener(
      'pointerup',
      (e) => {
        if (e.pointerId === pointerId) finish();
      },
      options,
    );
    // Escape возвращает исходное время и не должен закрыть само окно встречи.
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        onChange(base);
        finish();
      },
      { ...options, capture: true },
    );
    window.addEventListener('pointercancel', finish, options);
    window.addEventListener('blur', finish, options);
  }

  return { start, scale: frozen ?? scale, active: !!frozen };
}
