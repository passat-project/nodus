import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Absence, UpdateAbsenceBody } from '@nodus/contracts';

import type { DragEdge } from '../../../shared/ui/timeline/drag-math.js';
import type { Timeline } from '../../../shared/ui/timeline/timeline-scale.js';
import {
  useTimelineGestures,
  type GesturePeriod,
} from '../../../shared/ui/timeline/use-timeline-gestures.js';
import { isOptimisticAbsenceId, useUpdateAbsence } from '../api/absences-api.js';
import { buildDragCommit } from './absence-drag-commit.js';

export interface PendingAbsenceDrag {
  absence: Absence;
  next: GesturePeriod;
  patch: UpdateAbsenceBody;
}

/**
 * Управление жестами таймлайна отсутствий и диалогом подтверждения переноса
 * периода (#1097, #1171): держит предпросмотр полосы до ответа «Было → Станет»
 * и оптимистичной фиксации, предотвращая скачок полосы назад.
 */
export function useAbsenceDragConfirm({
  timeline,
  absences,
  absenceById,
  onCreate,
}: {
  timeline: Timeline;
  absences: readonly Absence[];
  absenceById: ReadonlyMap<string, Absence>;
  onCreate: (
    userId: string | null,
    startDate?: string,
    endDate?: string,
    time?: { startTime: string; endTime: string },
  ) => void;
}) {
  const updateAbsence = useUpdateAbsence();
  const [pending, setPending] = useState<PendingAbsenceDrag | null>(null);
  const [committing, setCommitting] = useState<
    (GesturePeriod & { userId: string; absenceId: string }) | null
  >(null);

  const commitDrag = useCallback(
    (absenceId: string, edge: DragEdge, delta: number, unit: 'day' | 'slot' = 'day') => {
      const absence = absenceById.get(absenceId);
      if (!absence || !absence.canEdit || isOptimisticAbsenceId(absenceId)) return null;
      const committed = buildDragCommit(absence, edge, delta, unit);
      if (!committed) return null;
      setPending({ absence, ...committed });
      return committed.next;
    },
    [absenceById],
  );

  const pendingRef = useRef(false);
  useEffect(() => {
    pendingRef.current = pending !== null;
  }, [pending]);

  const gestures = useTimelineGestures({
    timeline,
    trackAttr: 'data-absence-track',
    onBarCommit: commitDrag,
    onCreate,
    holdPreview: () => pendingRef.current,
  });
  const { settle } = gestures;

  useEffect(() => {
    if (!pendingRef.current) {
      settle();
      setCommitting(null);
    }
  }, [absences, settle]);

  const preview = useMemo(
    () =>
      pending
        ? { userId: pending.absence.userId, absenceId: pending.absence.id, ...pending.next }
        : committing,
    [pending, committing],
  );

  const cancelPending = useCallback(() => {
    pendingRef.current = false;
    setPending(null);
    settle();
  }, [settle]);

  const confirmPending = useCallback(() => {
    if (!pending) return;
    const current = pending;
    pendingRef.current = false;
    setCommitting({
      userId: current.absence.userId,
      absenceId: current.absence.id,
      ...current.next,
    });
    updateAbsence.mutate(
      { id: current.absence.id, patch: current.patch },
      { onSettled: () => setCommitting(null) },
    );
    setPending(null);
  }, [pending, updateAbsence]);

  return { gestures, pending, preview, commitDrag, cancelPending, confirmPending };
}
