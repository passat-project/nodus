// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProcessType, ProjectSchemeDocument } from '@nodus/contracts';

import { defaultCardForType } from './scheme-graph-helpers.js';
import {
  CARD_ENTER_AREA_DWELL_MS,
  CARD_LEAVE_AREA_DWELL_MS,
  useSchemeCardDragDwell,
} from './use-scheme-card-drag-dwell.js';

const taskType = { id: '00000000-0000-4000-8000-000000000001', name: 'КЖ' } as ProcessType;

const sampleScheme = (): ProjectSchemeDocument => ({
  areas: [
    {
      id: 'a1',
      treeNodeId: 'tn-1',
      condition: null,
      collapsed: false,
      position: { x: 100, y: 100 },
      width: 288,
      height: 180,
    },
  ],
  cards: [
    { ...defaultCardForType({ areaId: 'a1', taskType, existingCount: 0 }), id: 'c-in' },
    {
      ...defaultCardForType({ areaId: null, taskType, existingCount: 0 }),
      id: 'c-free',
      position: { x: 500, y: 100 },
    },
  ],
  edges: [],
  milestones: [],
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('useSchemeCardDragDwell (#1377)', () => {
  it('свободная карточка входит в папку только после паузы 350 мс, при быстром проносе остаётся вне папки', () => {
    vi.useFakeTimers();
    const scheme = sampleScheme();
    const { result, rerender } = renderHook(
      ({ drag }: { drag: { id: string; position: { x: number; y: number } } | null }) =>
        useSchemeCardDragDwell({ scheme, drag }),
      { initialProps: { drag: { id: 'card:c-free', position: { x: 140, y: 140 } } } },
    );

    // Сразу после наведения вход ещё не активирован (защита от случайного проноса мимо папки).
    expect(result.current.dropTargetAreaId).toBeNull();
    act(() => {
      vi.advanceTimersByTime(CARD_ENTER_AREA_DWELL_MS - 50);
    });
    expect(result.current.dropTargetAreaId).toBeNull();

    // После выдерживания паузы папка подсвечивается и готова принять карточку.
    act(() => {
      vi.advanceTimersByTime(60);
    });
    expect(result.current.dropTargetAreaId).toBe('a1');

    const drop = result.current.consumeDropOutcome('card:c-free', { x: 140, y: 140 });
    expect(drop.reparentIntent).toEqual({ kind: 'enter', areaId: 'a1' });

    // Повторное быстрое отпускание до паузы оставляет карточку вне папки (`stay`).
    rerender({ drag: { id: 'card:c-free', position: { x: 145, y: 145 } } });
    const fastDrop = result.current.consumeDropOutcome('card:c-free', { x: 145, y: 145 });
    expect(fastDrop.reparentIntent).toEqual({ kind: 'stay' });
  });

  it('карточка внутри папки упирается в границу до паузы 650 мс и открепляется только после удержания снаружи', () => {
    vi.useFakeTimers();
    const scheme = sampleScheme();
    const farOutside = { x: 450, y: 60 };
    const { result } = renderHook(
      ({ drag }: { drag: { id: string; position: { x: number; y: number } } | null }) =>
        useSchemeCardDragDwell({ scheme, drag }),
      { initialProps: { drag: { id: 'card:c-in', position: farOutside } } },
    );

    // До 650 мс граница держит карточку у стенки (ощутимая граница) и показывает предупреждение.
    expect(result.current.detachHoldingAreaId).toBe('a1');
    expect(result.current.detachReadyAreaId).toBeNull();
    expect(result.current.effectiveDrag?.position.x).toBeLessThan(100);

    // Если отпустить раньше паузы — карточка возвращается внутрь без раздувания папки.
    act(() => {
      vi.advanceTimersByTime(CARD_LEAVE_AREA_DWELL_MS - 100);
    });
    expect(result.current.detachReadyAreaId).toBeNull();

    // После 650 мс граница отпускает карточку к курсору снаружи.
    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(result.current.detachHoldingAreaId).toBeNull();
    expect(result.current.detachReadyAreaId).toBe('a1');
    expect(result.current.effectiveDrag?.position).toEqual(farOutside);

    const drop = result.current.consumeDropOutcome('card:c-in', farOutside);
    expect(drop.reparentIntent).toEqual({ kind: 'detach' });
  });
});
