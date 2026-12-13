// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useTableColumnLayout } from './use-table-column-layout.js';
import type { FieldDef, ViewField } from './use-view-fields.js';
import { uiPx } from '../ui/ui-scale.js';

/**
 * Единая машина ресайза и раскладки колонок (#1490): промежуточные кадры drag
 * держатся в локальном стейте без записи в store, коммит идёт один раз на
 * `onResizeEnd`; клавиатура (вне drag) коммитит сразу.
 */

function field(id: string, width: number): ViewField<FieldDef> {
  return { id, label: id, defaultVisible: true, visible: true, width };
}

describe('useTableColumnLayout', () => {
  it('во время drag обновляет только живую ширину колонки и коммитит в store один раз на pointerup', () => {
    const setWidth = vi.fn();
    const containerRef = { current: document.createElement('div') };
    const fields = [field('title', 300), field('stage', 160), field('assignee', 180)];

    const { result } = renderHook(() =>
      useTableColumnLayout({
        containerRef,
        fields,
        widthSet: new Set<string>(),
        setWidth,
        fixedTracksPx: uiPx(48),
        fixedTracksCount: 1,
        hasRows: true,
        viewKey: 'tasks.list',
      }),
    );

    act(() => {
      result.current.onResizeStart('stage');
      result.current.onResize('stage', 140);
      result.current.onResize('stage', 120);
    });

    // Промежуточные кадры drag не дёргают Zustand/localStorage и не трогают соседей.
    expect(setWidth).not.toHaveBeenCalled();
    expect(result.current.layoutFields.map((f) => [f.id, f.width])).toEqual([
      ['title', 300],
      ['stage', 120],
      ['assignee', 180],
    ]);

    act(() => {
      result.current.onResizeEnd('stage', 120);
    });
    expect(setWidth).toHaveBeenCalledTimes(1);
    expect(setWidth).toHaveBeenCalledWith('stage', 120);
  });

  it('при отмене drag (onResizeEnd(null)) откатывает живую ширину без записи в store', () => {
    const setWidth = vi.fn();
    const containerRef = { current: document.createElement('div') };
    const fields = [field('title', 300), field('stage', 160)];

    const { result } = renderHook(() =>
      useTableColumnLayout({
        containerRef,
        fields,
        widthSet: new Set<string>(),
        setWidth,
        fixedTracksPx: uiPx(48),
        fixedTracksCount: 1,
        hasRows: true,
      }),
    );

    act(() => {
      result.current.onResizeStart('stage');
      result.current.onResize('stage', 110);
      result.current.onResizeEnd('stage', null);
    });

    expect(setWidth).not.toHaveBeenCalled();
    expect(result.current.layoutFields.find((f) => f.id === 'stage')?.width).toBe(160);
  });

  it('шаг с клавиатуры вне drag сразу коммитится через setWidth', () => {
    const setWidth = vi.fn();
    const containerRef = { current: document.createElement('div') };
    const fields = [field('title', 300), field('stage', 160)];

    const { result } = renderHook(() =>
      useTableColumnLayout({
        containerRef,
        fields,
        widthSet: new Set<string>(),
        setWidth,
        fixedTracksPx: uiPx(48),
        fixedTracksCount: 1,
        hasRows: true,
      }),
    );

    act(() => {
      result.current.onResize('stage', 170);
    });
    expect(setWidth).toHaveBeenCalledTimes(1);
    expect(setWidth).toHaveBeenCalledWith('stage', 170);
  });
});
