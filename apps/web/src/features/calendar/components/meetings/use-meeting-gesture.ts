import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { MeetingInterval, MeetingSummary } from '@nodus/contracts';

import { proposedInterval, selectedSlots } from '../../lib/meeting-layout.js';

export type MeetingChange = { item: MeetingSummary; interval: MeetingInterval };
type Gesture =
  | { mode: 'create'; date: string; minute: number }
  | { mode: 'move' | 'resize'; period: MeetingSummary };

export function useMeetingGesture(onCreate: (date: string, interval: MeetingInterval) => void) {
  const [preview, setPreview] = useState<MeetingInterval | null>(null);
  const [change, setChange] = useState<MeetingChange | null>(null);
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

  function start(event: PointerEvent<HTMLElement>, gesture: Gesture) {
    clearSuppressTimer();
    suppress.current = false;
    if (event.button !== 0 || event.pointerType === 'touch' || change) return;
    const track = event.currentTarget.closest<HTMLElement>('[data-meeting-track]');
    if (!track) return;
    const rect = track.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dayIndex = Number(track.dataset.dayIndex ?? '0');
    const dayCount = Number(track.dataset.dayCount ?? '1');
    const minDayDelta = -dayIndex;
    const maxDayDelta = Math.max(0, dayCount - 1 - dayIndex);
    const scroll = track.closest<HTMLElement>('[data-meeting-hours]');
    const initial = scroll?.scrollTop ?? 0;
    const { clientX, clientY, pointerId } = event;
    dispose.current?.();
    const controller = new AbortController();
    dispose.current = () => controller.abort();
    const options = { signal: controller.signal };
    let proposed: MeetingInterval | undefined;
    let pointer = { x: clientX, y: clientY };
    function update() {
      const dx = pointer.x - clientX;
      const dy = pointer.y - clientY + (scroll?.scrollTop ?? 0) - initial;
      let next: MeetingInterval;
      if (gesture.mode === 'create') {
        // Отсчёт от полуночи, а не от точки захвата внутри ячейки. При прокрутке ось едет под курсором.
        const index = Math.max(
          0,
          Math.min(47, Math.floor(((clientY + dy - rect.top) * 48) / rect.height)),
        );
        const last = index * 30;
        if (!proposed && last === gesture.minute && Math.abs(dy) < 5) return;
        next = selectedSlots(gesture.date, gesture.minute, last);
      } else {
        if (!proposed && Math.hypot(dx, dy) < 5) return;
        // При растяжении края (`resize`) день не меняется; при переносе (`move`) держим в видимых колонках.
        const rawDayDelta =
          gesture.mode === 'resize' ? 0 : Math.floor((pointer.x - rect.left) / rect.width);
        const dayDelta = Math.max(minDayDelta, Math.min(maxDayDelta, rawDayDelta));
        next = proposedInterval(gesture, dayDelta, (dy / rect.height) * 1440);
      }
      if (proposed?.startsAt === next.startsAt && proposed.endsAt === next.endsAt) return;
      proposed = next;
      setPreview(proposed);
    }
    function move(e: globalThis.PointerEvent) {
      if (e.pointerId !== pointerId) return;
      pointer = { x: e.clientX, y: e.clientY };
      update();
    }
    function cancel() {
      controller.abort();
      setPreview(null);
    }
    window.addEventListener('pointermove', move, options);
    scroll?.addEventListener('scroll', update, options);
    window.addEventListener(
      'pointerup',
      (e) => {
        if (e.pointerId !== pointerId) return;
        move(e);
        cancel();
        if (!proposed) return;
        suppress.current = true;
        // Если `pointerup` произошёл вне сетки, синтетический `click` внутрь не придёт — снимаем флаг.
        suppressTimer.current = window.setTimeout(() => {
          suppress.current = false;
          suppressTimer.current = null;
        }, 0);
        if (gesture.mode === 'create') onCreate(gesture.date, proposed);
        else if (
          gesture.period.startsAt !== proposed.startsAt ||
          gesture.period.endsAt !== proposed.endsAt
        ) {
          setChange({ item: gesture.period, interval: proposed });
        }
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
    change,
    clear: () => setChange(null),
    preview: change?.interval ?? preview,
    consumeClick: () => {
      const result = suppress.current;
      suppress.current = false;
      return result;
    },
  };
}
