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

  it('явная ручная правка гибкой колонки после перезагрузки не отскакивает к краю зоны', () => {
    const setWidth = vi.fn();
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 1000 });
    const cellName = document.createElement('span');
    cellName.dataset.cellField = 'name';
    const innerName = document.createElement('span');
    Object.defineProperty(innerName, 'scrollWidth', { configurable: true, value: 200 });
    cellName.append(innerName);
    const cellHolders = document.createElement('span');
    cellHolders.dataset.cellField = 'holders';
    const innerHolders = document.createElement('span');
    Object.defineProperty(innerHolders, 'scrollWidth', { configurable: true, value: 120 });
    cellHolders.append(innerHolders);
    container.append(cellName, cellHolders);

    const fields: ViewField<FieldDef>[] = [
      {
        id: 'name',
        label: 'name',
        defaultVisible: true,
        visible: true,
        flex: true,
        minWidth: 180,
        maxWidth: 800,
        width: 300,
      },
      {
        id: 'holders',
        label: 'holders',
        defaultVisible: true,
        visible: true,
        minWidth: 128,
        maxWidth: 128,
        defaultWidth: 128,
      },
    ];

    const { result } = renderHook(() =>
      useTableColumnLayout({
        containerRef: { current: container },
        fields,
        widthSet: new Set(['name']),
        setWidth,
        fixedTracksPx: uiPx(48),
        fixedTracksCount: 1,
        hasRows: true,
      }),
    );

    // После перезагрузки гибкая колонка дотянута до края зоны (> 300px).
    expect(result.current.layoutFields[0]?.width).toBeGreaterThan(300);

    // Пользователь перетащил/вызвал автоподбор ровно на прежнюю ширину 300px:
    // manualEdits.name вырос — колонка фиксируется на 300px, не отскакивая обратно.
    act(() => {
      result.current.onResizeStart('name');
      result.current.onResize('name', 300);
      result.current.onResizeEnd('name', 300);
    });
    expect(setWidth).toHaveBeenCalledWith('name', 300);
    expect(result.current.layoutFields[0]?.width).toBe(300);
  });

  it('ограничивает ресайз и автоподбор шириной рабочей зоны, мягко сжимая flex-колонку вместо вылета за экран', () => {
    const setWidth = vi.fn();
    const container = document.createElement('div');
    Object.defineProperty(container, 'clientWidth', { configurable: true, value: 800 });

    const fields: ViewField<FieldDef>[] = [
      {
        id: 'name',
        label: 'name',
        defaultVisible: true,
        visible: true,
        flex: true,
        minWidth: 160,
        maxWidth: 640,
        width: 400,
      },
      {
        id: 'owner',
        label: 'owner',
        defaultVisible: true,
        visible: true,
        minWidth: 100,
        maxWidth: 300,
        width: 150,
      },
      {
        id: 'size',
        label: 'size',
        defaultVisible: true,
        visible: true,
        minWidth: 80,
        maxWidth: 160,
        width: 100,
      },
    ];

    const { result } = renderHook(() =>
      useTableColumnLayout({
        containerRef: { current: container },
        fields,
        widthSet: new Set(['name', 'owner', 'size']),
        setWidth,
        fixedTracksPx: uiPx(48),
        fixedTracksCount: 1,
        hasRows: true,
      }),
    );

    // Попытка вытянуть flex-колонку `name` за край 800px упирается в свободное место контейнера.
    act(() => {
      result.current.onResizeStart('name');
      result.current.onResize('name', 750);
    });
    const nameWidth = result.current.layoutFields.find((f) => f.id === 'name')?.width ?? 0;
    const ownerWidth = result.current.layoutFields.find((f) => f.id === 'owner')?.width ?? 0;
    const sizeWidth = result.current.layoutFields.find((f) => f.id === 'size')?.width ?? 0;
    expect(
      nameWidth + ownerWidth + sizeWidth + uiPx(48) + uiPx(32) + uiPx(12) * 3,
    ).toBeLessThanOrEqual(800);

    act(() => {
      result.current.onResizeEnd('name', null);
    });

    // Расширение не-гибкой колонки `owner` забирает переполнение у `name`, сохраняя таблицу в 800px.
    act(() => {
      result.current.onResize('owner', 260);
    });
    expect(setWidth).toHaveBeenCalledWith('owner', 260);
    expect(setWidth).toHaveBeenCalledWith('name', expect.any(Number));
    const committedName = setWidth.mock.calls.find(([id]) => id === 'name')?.[1] as number;
    expect(committedName + 260 + 100 + uiPx(48) + uiPx(32) + uiPx(12) * 3).toBeLessThanOrEqual(800);
  });
});
