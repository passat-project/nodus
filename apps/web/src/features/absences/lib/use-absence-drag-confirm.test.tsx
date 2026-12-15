// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Absence } from '@nodus/contracts';

const updateMutate = vi.hoisted(() => vi.fn());
const settleMock = vi.hoisted(() => vi.fn());
const holdPreviewSpies = vi.hoisted(() => ({ last: undefined as (() => boolean) | undefined }));

vi.mock('../api/absences-api.js', () => ({
  isOptimisticAbsenceId: (id: string) => id.startsWith('optimistic:'),
  useUpdateAbsence: () => ({ mutate: updateMutate }),
}));

vi.mock('../../../shared/ui/timeline/use-timeline-gestures.js', () => ({
  useTimelineGestures: (opts: { holdPreview: () => boolean }) => {
    holdPreviewSpies.last = opts.holdPreview;
    return { settle: settleMock, dragging: null };
  },
}));

import { useAbsenceDragConfirm } from './use-absence-drag-confirm.js';

/** Фабрика отсутствия для тестов жестов перетаскивания. */
function makeAbsence(overrides: Partial<Absence> = {}): Absence {
  return {
    id: 'abs-1',
    userId: 'u-1',
    type: 'vacation',
    status: 'planned',
    startDate: '2026-07-10',
    endDate: '2026-07-15',
    startTime: null,
    endTime: null,
    substitute: null,
    comment: null,
    decisionComment: null,
    decidedBy: null,
    decidedAt: null,
    createdById: 'u-1',
    createdAt: '2026-06-01T00:00:00Z',
    updatedAt: '2026-06-01T00:00:00Z',
    canEdit: true,
    canApprove: false,
    ...overrides,
  };
}

describe('useAbsenceDragConfirm (#1097, #1171)', () => {
  beforeEach(() => {
    updateMutate.mockReset();
    settleMock.mockReset();
    holdPreviewSpies.last = undefined;
  });

  afterEach(() => {
    cleanup();
  });

  it('игнорирует отсутствие без canEdit, неизвестный ID и оптимистичный ID', () => {
    const readonlyAbs = makeAbsence({ id: 'abs-ro', canEdit: false });
    const optAbs = makeAbsence({ id: 'optimistic:1', canEdit: true });
    const map = new Map([
      [readonlyAbs.id, readonlyAbs],
      [optAbs.id, optAbs],
    ]);

    const { result } = renderHook(() =>
      useAbsenceDragConfirm({
        timeline: {} as never,
        absences: [readonlyAbs, optAbs],
        absenceById: map,
        onCreate: vi.fn(),
      }),
    );

    expect(result.current.commitDrag('missing', 'move', 2)).toBeNull();
    expect(result.current.commitDrag('abs-ro', 'move', 2)).toBeNull();
    expect(result.current.commitDrag('optimistic:1', 'move', 2)).toBeNull();
    expect(result.current.pending).toBeNull();
    expect(result.current.preview).toBeNull();
  });

  it('удерживает предпросмотр до подтверждения или отмены и отправляет patch при confirmPending', () => {
    const abs = makeAbsence();
    const absences = [abs];
    const map = new Map([[abs.id, abs]]);

    const { result } = renderHook(() =>
      useAbsenceDragConfirm({
        timeline: {} as never,
        absences,
        absenceById: map,
        onCreate: vi.fn(),
      }),
    );

    // Сдвиг на 2 дня вперёд выставляет pending и preview.
    let nextPeriod: unknown;
    act(() => {
      nextPeriod = result.current.commitDrag('abs-1', 'move', 2);
    });
    expect(nextPeriod).toEqual({ startDate: '2026-07-12', endDate: '2026-07-17' });
    expect(result.current.pending?.patch).toEqual({
      startDate: '2026-07-12',
      endDate: '2026-07-17',
    });
    expect(result.current.preview).toEqual({
      userId: 'u-1',
      absenceId: 'abs-1',
      startDate: '2026-07-12',
      endDate: '2026-07-17',
    });
    expect(holdPreviewSpies.last?.()).toBe(true);

    // Отмена очищает pending и вызывает settle.
    act(() => result.current.cancelPending());
    expect(result.current.pending).toBeNull();
    expect(result.current.preview).toBeNull();
    expect(settleMock).toHaveBeenCalled();

    // Повторный сдвиг и подтверждение: вызывает updateAbsence.mutate с onSettled.
    act(() => {
      result.current.commitDrag('abs-1', 'end', 3);
    });
    act(() => result.current.confirmPending());

    expect(result.current.pending).toBeNull();
    expect(updateMutate).toHaveBeenCalledTimes(1);
    expect(updateMutate).toHaveBeenCalledWith(
      { id: 'abs-1', patch: { endDate: '2026-07-18' } },
      expect.objectContaining({ onSettled: expect.any(Function) }),
    );
    // До onSettled полоса удерживается через committing.
    expect(result.current.preview).not.toBeNull();
    const onSettled = (updateMutate.mock.calls[0]?.[1] as { onSettled: () => void }).onSettled;
    act(() => onSettled());
    expect(result.current.preview).toBeNull();
  });
});
