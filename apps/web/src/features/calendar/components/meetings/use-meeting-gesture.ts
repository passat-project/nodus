import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { MeetingInterval, MeetingSummary } from '@nodus/contracts';

import { proposedInterval } from '../../lib/meeting-layout.js';

export type MeetingChange = { item: MeetingSummary; interval: MeetingInterval };
type Gesture =
  | { mode: 'create'; date: string; minute: number }
  | { mode: 'move' | 'resize'; period: MeetingSummary };

export function useMeetingGesture(onCreate: (date: string, interval: MeetingInterval) => void) {
  const [preview, setPreview] = useState<MeetingInterval | null>(null);
  const [change, setChange] = useState<MeetingChange | null>(null);
  const dispose = useRef<(() => void) | null>(null);
  const suppress = useRef(false);
  useEffect(() => () => dispose.current?.(), []);

  function start(event: PointerEvent<HTMLElement>, gesture: Gesture) {
    suppress.current = false;
    if (event.button !== 0 || event.pointerType === 'touch' || change) return;
    const track = event.currentTarget.closest<HTMLElement>('[data-meeting-track]');
    if (!track) return;
    const rect = track.getBoundingClientRect();
    const scroll = track.closest<HTMLElement>('[data-meeting-hours]');
    const initial = scroll?.scrollTop ?? 0;
    const { clientX, clientY, pointerId } = event;
    dispose.current?.();
    const controller = new AbortController();
    dispose.current = () => controller.abort();
    const options = { signal: controller.signal };
    let proposed: MeetingInterval | undefined;
    function move(e: globalThis.PointerEvent) {
      if (e.pointerId !== pointerId) return;
      const dx = e.clientX - clientX;
      const dy = e.clientY - clientY + (scroll?.scrollTop ?? 0) - initial;
      if (!proposed && Math.hypot(dx, dy) < 5) return;
      const dayDelta = Math.floor((e.clientX - rect.left) / rect.width);
      const minutes = (dy / rect.height) * 1440;
      proposed = proposedInterval(gesture, dayDelta, minutes);
      setPreview(proposed);
    }
    function cancel() {
      controller.abort();
      setPreview(null);
    }
    window.addEventListener('pointermove', move, options);
    window.addEventListener(
      'pointerup',
      (e) => {
        if (e.pointerId !== pointerId) return;
        cancel();
        if (!proposed) return;
        suppress.current = true;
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
