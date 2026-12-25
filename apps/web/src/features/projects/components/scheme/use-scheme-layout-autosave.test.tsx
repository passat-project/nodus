// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectSchemeDocument } from '@nodus/contracts';

import {
  SCHEME_LAYOUT_DEBOUNCE_MS,
  useSchemeLayoutAutosave,
} from './use-scheme-layout-autosave.js';

const toastError = vi.fn();
vi.mock('sonner', () => ({ toast: { error: (...args: unknown[]) => toastError(...args) } }));

const makeScheme = (
  areaX: number,
  cardX = 24,
  areaId: string | null = 'a1',
): ProjectSchemeDocument => ({
  areas: [
    {
      id: 'a1',
      treeNodeId: 'tn-1',
      condition: null,
      collapsed: false,
      position: { x: areaX, y: 100 },
      width: 288,
      height: 180,
    },
  ],
  cards: [
    {
      id: 'c1',
      areaId,
      typeId: '00000000-0000-4000-8000-000000000001',
      name: 'КЖ',
      title: { kind: 'literal', value: 'КЖ' },
      description: null,
      fields: [],
      deadline: { kind: 'none' },
      assignee: { kind: 'project_role', role: 'manager' },
      createdBy: 'scheme',
      quantity: { kind: 'single' },
      place: 'area_folder',
      joinMode: 'all',
      condition: null,
      enabled: true,
      portsCollapsed: true,
      position: { x: cardX, y: 60 },
    },
  ],
  edges: [],
  milestones: [],
});

beforeEach(() => {
  vi.useFakeTimers();
  toastError.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('useSchemeLayoutAutosave (#1376)', () => {
  it('автосохраняет визуальные перемещения после 600 мс тишины и вызывает onSaved', async () => {
    const baseline = makeScheme(100);
    const moved = makeScheme(260, 44);
    const save = vi.fn().mockResolvedValue({ scheme: moved });
    const onSaved = vi.fn();

    renderHook(() =>
      useSchemeLayoutAutosave({
        scopeKey: 'type:t1',
        enabled: true,
        draft: moved,
        baseline,
        save,
        onSaved,
      }),
    );

    expect(save).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(SCHEME_LAYOUT_DEBOUNCE_MS);
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(
      {
        areas: { a1: { position: { x: 260, y: 100 } } },
        cards: { c1: { position: { x: 44, y: 60 } } },
        edges: {},
      },
      expect.any(AbortSignal),
    );
    expect(onSaved).toHaveBeenCalledWith(moved);
  });

  it('немедленно сбрасывает накопленный layout при размонтировании (уходе со страницы)', async () => {
    const baseline = makeScheme(100);
    const moved = makeScheme(310);
    const save = vi.fn().mockResolvedValue({ scheme: moved });

    const { unmount } = renderHook(() =>
      useSchemeLayoutAutosave({
        scopeKey: 'type:t1',
        enabled: true,
        draft: moved,
        baseline,
        save,
        onSaved: vi.fn(),
      }),
    );

    expect(save).not.toHaveBeenCalled();
    await act(async () => {
      unmount();
    });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it('cancelPending отменяет отложенную отправку, а ошибка сохранения показывает toast', async () => {
    const baseline = makeScheme(100);
    const moved = makeScheme(220);
    const save = vi.fn().mockRejectedValue(new Error('network'));

    const { result, rerender } = renderHook(
      ({ draft }) =>
        useSchemeLayoutAutosave({
          scopeKey: 'project:p1',
          enabled: true,
          draft,
          baseline,
          save,
          onSaved: vi.fn(),
        }),
      { initialProps: { draft: moved } },
    );

    result.current.cancelPending();
    await act(async () => {
      vi.advanceTimersByTime(SCHEME_LAYOUT_DEBOUNCE_MS);
    });
    expect(save).not.toHaveBeenCalled();

    rerender({ draft: makeScheme(250) });
    await act(async () => {
      vi.advanceTimersByTime(SCHEME_LAYOUT_DEBOUNCE_MS);
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(toastError).toHaveBeenCalledTimes(1);
  });
});
