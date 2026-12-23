// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./use-creation-formula-prefill.js', () => ({
  useCreationFormulaPrefill: () => ({ version: 0, values: {} }),
}));

import { createTrackingRefs } from './task-create-window-model.js';
import { useTaskCreateAutoPrefill } from './use-task-create-auto-prefill.js';

/** Тест разделения `sessionSeq` и `seq` в `useTaskCreateAutoPrefill` (#1808):
 *  смена ветки старта перезапускает префиллы, но не сбрасывает прикреплённые файлы. */
describe('useTaskCreateAutoPrefill: сохранение файлов при смене ветки старта (#1808)', () => {
  afterEach(cleanup);

  it('не вызывает resetCreateFiles при росте seq (смена ветки) и вызывает при росте sessionSeq', () => {
    const resetCreateFiles = vi.fn();
    const setDraft = vi.fn();
    const trackingRef = { current: createTrackingRefs() };
    const baseProps = {
      open: true,
      preview: false,
      form: { fields: [], chips: [] },
      hostKind: 'task' as const,
      formulaProjectId: null,
      nodeId: null,
      parentId: null,
      fieldDefs: [],
      authorDepartmentId: null,
      trackingRef,
      setDraft,
      resetCreateFiles,
    };

    const { rerender } = renderHook(
      ({ sessionSeq, seq }) => useTaskCreateAutoPrefill({ ...baseProps, sessionSeq, seq }),
      { initialProps: { sessionSeq: 1, seq: 1 } },
    );
    expect(resetCreateFiles).toHaveBeenCalledTimes(1);

    // Смена ветки старта увеличивает `seq`, но `sessionSeq` прежний — файлы сохраняются.
    rerender({ sessionSeq: 1, seq: 2 });
    rerender({ sessionSeq: 1, seq: 3 });
    expect(resetCreateFiles).toHaveBeenCalledTimes(1);

    // Повторное открытие окна увеличивает `sessionSeq` — очередь файлов сбрасывается.
    rerender({ sessionSeq: 2, seq: 4 });
    expect(resetCreateFiles).toHaveBeenCalledTimes(2);
  });
});
