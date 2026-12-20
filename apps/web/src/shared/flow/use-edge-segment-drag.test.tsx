// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { FlowPt } from './edge-geometry.js';
import { useEdgeSegmentDrag } from './use-edge-segment-drag.js';

// Мок хуков React Flow: 1:1 координаты и один соседний узел на x = 150 для проверки магнита.
const mockNodeLookup = new Map([
  [
    'n1',
    {
      internals: { positionAbsolute: { x: 150, y: 80 } },
      measured: { width: 100, height: 40 },
    },
  ],
]);

vi.mock('@xyflow/react', () => ({
  useReactFlow: () => ({
    screenToFlowPosition: (p: FlowPt) => p,
    getZoom: () => 1,
  }),
  useStoreApi: () => ({
    getState: () => ({ nodeLookup: mockNodeLookup }),
  }),
}));

afterEach(cleanup);

function SegmentHarness({
  points,
  sSide = 'r',
  dSide = 't',
  selected = true,
  onWaypoints,
}: {
  points: readonly FlowPt[];
  sSide?: 't' | 'r' | 'b' | 'l';
  dSide?: 't' | 'r' | 'b' | 'l';
  selected?: boolean;
  onWaypoints?: (wp: FlowPt[] | null) => void;
}) {
  const { activePoints, segments, handlersForSegment } = useEdgeSegmentDrag({
    points,
    sSide,
    dSide,
    selected,
    onWaypoints,
  });
  return (
    <svg data-points={JSON.stringify(activePoints)}>
      {segments.map((seg) => (
        <path
          key={seg.index}
          data-testid={`seg-${seg.index}`}
          data-axis={seg.axis}
          d={`M ${seg.a.x} ${seg.a.y} L ${seg.b.x} ${seg.b.y}`}
          {...handlersForSegment(seg)}
        />
      ))}
    </svg>
  );
}

describe('useEdgeSegmentDrag (#1378)', () => {
  it('рендерит хит-полосы для всех сегментов выделенной связи и сохраняет waypoints с магнитом к узлу', () => {
    const onWaypoints = vi.fn();
    const base: FlowPt[] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 120 },
    ];
    const { getByTestId } = render(<SegmentHarness points={base} onWaypoints={onWaypoints} />);

    // Оба сегмента «уголка» интерактивны: горизонтальный (y) и вертикальный (x).
    const seg0 = getByTestId('seg-0');
    const seg1 = getByTestId('seg-1');
    expect(seg0.getAttribute('data-axis')).toBe('y');
    expect(seg1.getAttribute('data-axis')).toBe('x');

    // Стабаем setPointerCapture, отсутствующий в jsdom.
    seg1.setPointerCapture = vi.fn();

    // Тянем вертикальный сегмент к x = 152 (в пределах порога 6px от левого края узла x = 150).
    fireEvent.pointerDown(seg1, { button: 0, pointerId: 1, clientX: 100, clientY: 60 });
    fireEvent.pointerMove(seg1, { pointerId: 1, clientX: 152, clientY: 60 });
    fireEvent.pointerUp(seg1, { pointerId: 1, clientX: 152, clientY: 60 });

    expect(onWaypoints).toHaveBeenCalledTimes(1);
    const saved = onWaypoints.mock.calls[0]![0] as FlowPt[];
    // Примагнитилось ровно к x = 150!
    expect(saved[0]).toEqual({ x: 150, y: 0 });
    expect(saved[1]!.x).toBe(150);
  });

  it('двойной клик сбрасывает waypoints в null, а pointerCancel отменяет перетаскивание', () => {
    const onWaypoints = vi.fn();
    const base: FlowPt[] = [
      { x: 0, y: 0 },
      { x: 200, y: 0 },
    ];
    const { getByTestId } = render(<SegmentHarness points={base} onWaypoints={onWaypoints} />);
    const seg0 = getByTestId('seg-0');
    seg0.setPointerCapture = vi.fn();

    fireEvent.pointerDown(seg0, { button: 0, pointerId: 1, clientX: 100, clientY: 0 });
    fireEvent.pointerMove(seg0, { pointerId: 1, clientX: 100, clientY: 60 });
    fireEvent.pointerCancel(seg0);
    expect(onWaypoints).not.toHaveBeenCalled();

    fireEvent.doubleClick(seg0);
    expect(onWaypoints).toHaveBeenCalledWith(null);
  });

  it('при схлопывании П-образного обхода (5 → 1 сегмент) драг не залипает и сохраняет прямую', () => {
    const onWaypoints = vi.fn();
    const uBend: FlowPt[] = [
      { x: 0, y: 0 },
      { x: 40, y: 0 },
      { x: 40, y: 80 },
      { x: 160, y: 80 },
      { x: 160, y: 0 },
      { x: 200, y: 0 },
    ];
    const { container, getByTestId, queryByTestId } = render(
      <SegmentHarness points={uBend} sSide="r" dSide="l" onWaypoints={onWaypoints} />,
    );

    const seg2 = getByTestId('seg-2');
    fireEvent.pointerDown(seg2, { button: 0, pointerId: 7, clientX: 100, clientY: 80 });
    // Подтягиваем средний сегмент к линии портов y = 0 (попадает в магнит selfLines y = 0):
    // ломаная схлопывается до 1 сегмента, и исходный <path data-testid="seg-2"> размонтируется.
    fireEvent.pointerMove(window, { pointerId: 7, clientX: 100, clientY: 2 });
    expect(queryByTestId('seg-2')).toBeNull();
    expect(queryByTestId('seg-0')).not.toBeNull();

    // Завершаем жест на window: onWaypoints получает [], а dragPoints сбрасывается.
    fireEvent.pointerUp(window, { pointerId: 7, clientX: 100, clientY: 2 });
    expect(onWaypoints).toHaveBeenCalledTimes(1);
    expect(onWaypoints).toHaveBeenCalledWith([]);
    // После сброса dragPoints activePoints снова равен входным props (не залип).
    expect(container.querySelector('svg')?.getAttribute('data-points')).toBe(JSON.stringify(uBend));
  });

  it('для невыделенной связи хит-полосы не рендерятся', () => {
    const { queryByTestId } = render(
      <SegmentHarness
        points={[
          { x: 0, y: 0 },
          { x: 200, y: 0 },
        ]}
        selected={false}
        onWaypoints={vi.fn()}
      />,
    );
    expect(queryByTestId('seg-0')).toBeNull();
  });

  it('клик меньше порога DRAG_THRESHOLD_PX не коммитит, а Escape и blur отменяют драг (W16-22)', () => {
    const onWaypoints = vi.fn();
    const base: FlowPt[] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 120 },
    ];
    const { getByTestId } = render(<SegmentHarness points={base} onWaypoints={onWaypoints} />);
    const seg1 = getByTestId('seg-1');

    // Микросдвиг 2px (меньше порога 4px) — клик, не коммитит waypoints.
    fireEvent.pointerDown(seg1, { button: 0, pointerId: 2, clientX: 100, clientY: 60 });
    fireEvent.pointerMove(window, { pointerId: 2, clientX: 102, clientY: 60 });
    fireEvent.pointerUp(window, { pointerId: 2, clientX: 102, clientY: 60 });
    expect(onWaypoints).not.toHaveBeenCalled();

    // Escape во время драга отменяет коммит.
    fireEvent.pointerDown(seg1, { button: 0, pointerId: 3, clientX: 100, clientY: 60 });
    fireEvent.pointerMove(window, { pointerId: 3, clientX: 160, clientY: 60 });
    fireEvent.keyDown(window, { key: 'Escape' });
    fireEvent.pointerUp(window, { pointerId: 3, clientX: 160, clientY: 60 });
    expect(onWaypoints).not.toHaveBeenCalled();
  });
});
