// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ui, type DashboardWidget } from '@nodus/contracts';

import { DashboardGrid } from '../components/dashboard-grid.js';
import { DashboardRuntimeProvider } from './dashboard-runtime.js';

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
}));

/** В jsdom PointerEvent может отсутствовать — подставляем совместимый полифилл с pointerId. */
class PointerEventPolyfill extends MouseEvent {
  readonly pointerId: number;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 1;
  }
}
if (typeof globalThis.PointerEvent === 'undefined') {
  globalThis.PointerEvent = PointerEventPolyfill as unknown as typeof PointerEvent;
}

const twoBanners: readonly DashboardWidget[] = [
  {
    id: 'w-left',
    kind: 'banner',
    title: 'Левый блок',
    layout: { x: 0, y: 0, w: 6, h: 4 },
    body: 'Текст 1',
    tone: 'chart-1',
  },
  {
    id: 'w-right',
    kind: 'banner',
    title: 'Правый блок',
    layout: { x: 6, y: 0, w: 6, h: 4 },
    body: 'Текст 2',
    tone: 'chart-2',
  },
];

/** Настраивает геометрию сетки 1200px (шаг 101.33px на колонку, 62px на строку) в jsdom. */
function mockGridGeometry(container: HTMLElement) {
  const grid = container.querySelector<HTMLElement>('.nodus-dashboard-grid');
  if (grid) {
    Object.defineProperty(grid, 'clientWidth', { configurable: true, value: 1200 });
    grid.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 1200,
        height: 400,
        right: 1200,
        bottom: 400,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
  }
  const leftItem = container.querySelector<HTMLElement>('[data-grid-item-id="w-left"]');
  if (leftItem) {
    leftItem.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        width: 592,
        height: 232,
        right: 592,
        bottom: 232,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
  }
}

/** Рендер DashboardGrid в чистом QueryClientProvider для тестов Pointer Events. */
function renderGrid(isEditing: boolean, onLayoutChange = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={qc}>
      <DashboardRuntimeProvider value={{ queryPrefix: 'test', queryWidget: vi.fn() }}>
        <DashboardGrid
          widgets={twoBanners}
          globalPeriod="30d"
          isEditing={isEditing}
          selectedId={null}
          onLayoutChange={onLayoutChange}
          onSelect={vi.fn()}
          onDuplicate={vi.fn()}
          onRemove={vi.fn()}
        />
      </DashboardRuntimeProvider>
    </QueryClientProvider>,
  );
  mockGridGeometry(view.container);
  return { ...view, onLayoutChange };
}

afterEach(() => {
  cleanup();
  document.body.classList.remove('nodus-grid-dragging');
});

/** Юнит-тесты Pointer Events сетки (drag-and-swap и ресайз e/s/se, #1201). */
describe('useGridPointerInteraction + DashboardGrid (#1201)', () => {
  it('перетаскивает карточку за шапку, делает swap при наведении на соседа и коммитит раскладку', () => {
    const { onLayoutChange } = renderGrid(true);
    const leftTitle = screen.getByText('Левый блок');

    // Старт перетаскивания левой кнопкой мыши.
    fireEvent.pointerDown(leftTitle, { button: 0, pointerId: 1, clientX: 100, clientY: 20 });

    // Смещение меньше порога DRAG_THRESHOLD_PX (4px) не включает drag.
    fireEvent(window, new PointerEvent('pointermove', { pointerId: 1, clientX: 101, clientY: 21 }));
    expect(document.body.classList.contains('nodus-grid-dragging')).toBe(false);

    // Переносим курсор на правую карточку (x=850 => pointerCol ~ 8.4) — включается drag + swap.
    fireEvent(window, new PointerEvent('pointermove', { pointerId: 1, clientX: 850, clientY: 40 }));
    expect(document.body.classList.contains('nodus-grid-dragging')).toBe(true);

    // Отпускаем — коммитится раскладка со свапом w-left (x=6) и w-right (x=0).
    fireEvent(window, new PointerEvent('pointerup', { pointerId: 1, clientX: 850, clientY: 40 }));
    expect(document.body.classList.contains('nodus-grid-dragging')).toBe(false);
    expect(onLayoutChange).toHaveBeenCalledTimes(1);
    const committed = onLayoutChange.mock.calls[0]![0] as { i: string; x: number; y: number }[];
    expect(committed.find((r) => r.i === 'w-left')).toMatchObject({ x: 6, y: 0 });
    expect(committed.find((r) => r.i === 'w-right')).toMatchObject({ x: 0, y: 0 });
  });

  it('игнорирует клик по кнопке в шапке и правую кнопку мыши при попытке drag', () => {
    const { onLayoutChange } = renderGrid(true);
    const removeButtons = screen.getAllByRole('button', {
      name: ui.home.dashboard.widgetDelete,
    });
    fireEvent.pointerDown(removeButtons[0]!, {
      button: 0,
      pointerId: 2,
      clientX: 50,
      clientY: 20,
    });
    fireEvent(window, new PointerEvent('pointermove', { pointerId: 2, clientX: 850, clientY: 40 }));
    fireEvent(window, new PointerEvent('pointerup', { pointerId: 2 }));
    expect(onLayoutChange).not.toHaveBeenCalled();

    // Правая кнопка мыши не начинает перетаскивание.
    fireEvent.pointerDown(screen.getByText('Левый блок'), {
      button: 2,
      pointerId: 3,
      clientX: 50,
      clientY: 20,
    });
    fireEvent(window, new PointerEvent('pointermove', { pointerId: 3, clientX: 850, clientY: 40 }));
    fireEvent(window, new PointerEvent('pointerup', { pointerId: 3 }));
    expect(onLayoutChange).not.toHaveBeenCalled();
  });

  it('меняет размер за грани e, s и уголок se, показывая индикатор габаритов', () => {
    const { onLayoutChange } = renderGrid(true);

    // Ресайз по ширине (e): уменьшаем w-left с 6 до 4 (-202px).
    const eastHandles = screen.getAllByRole('separator', {
      name: ui.home.dashboard.resizeWidth,
    });
    fireEvent.pointerDown(eastHandles[0]!, { button: 0, pointerId: 10, clientX: 600, clientY: 50 });
    fireEvent(
      window,
      new PointerEvent('pointermove', { pointerId: 10, clientX: 398, clientY: 50 }),
    );
    expect(screen.getByText('4 × 4')).toBeTruthy();
    fireEvent(window, new PointerEvent('pointerup', { pointerId: 10 }));
    expect(onLayoutChange).toHaveBeenCalledTimes(1);
    expect(onLayoutChange.mock.calls[0]![0][0]).toMatchObject({ i: 'w-left', w: 4, h: 4 });

    // Ресайз по высоте (s): увеличиваем высоту на 2 строки (+124px).
    const southHandles = screen.getAllByRole('separator', {
      name: ui.home.dashboard.resizeHeight,
    });
    fireEvent.pointerDown(southHandles[0]!, {
      button: 0,
      pointerId: 11,
      clientX: 200,
      clientY: 200,
    });
    fireEvent(
      window,
      new PointerEvent('pointermove', { pointerId: 11, clientX: 200, clientY: 324 }),
    );
    expect(screen.getByText('6 × 6')).toBeTruthy();
    fireEvent(window, new PointerEvent('pointerup', { pointerId: 11 }));
    expect(onLayoutChange).toHaveBeenCalledTimes(2);
    expect(onLayoutChange.mock.calls[1]![0][0]).toMatchObject({ i: 'w-left', w: 6, h: 6 });

    // Ресайз за уголок (se): меняем одновременно ширину и высоту.
    const cornerHandles = screen.getAllByRole('separator', {
      name: ui.home.dashboard.resizeCorner,
    });
    fireEvent.pointerDown(cornerHandles[0]!, {
      button: 0,
      pointerId: 12,
      clientX: 600,
      clientY: 200,
    });
    fireEvent(
      window,
      new PointerEvent('pointermove', { pointerId: 12, clientX: 702, clientY: 262 }),
    );
    expect(screen.getByText('7 × 5')).toBeTruthy();
    fireEvent(window, new PointerEvent('pointerup', { pointerId: 12 }));
    expect(onLayoutChange).toHaveBeenCalledTimes(3);
  });

  it('сбрасывает активный drag при выходе из режима редактирования (isEditing=false)', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onLayoutChange = vi.fn();
    const runtime = { queryPrefix: 'test', queryWidget: vi.fn() };
    const { container, rerender } = render(
      <QueryClientProvider client={qc}>
        <DashboardRuntimeProvider value={runtime}>
          <DashboardGrid
            widgets={twoBanners}
            globalPeriod="30d"
            isEditing={true}
            selectedId={null}
            onLayoutChange={onLayoutChange}
            onSelect={vi.fn()}
            onDuplicate={vi.fn()}
            onRemove={vi.fn()}
          />
        </DashboardRuntimeProvider>
      </QueryClientProvider>,
    );
    mockGridGeometry(container);

    fireEvent.pointerDown(screen.getByText('Левый блок'), {
      button: 0,
      pointerId: 20,
      clientX: 50,
      clientY: 20,
    });
    fireEvent(
      window,
      new PointerEvent('pointermove', { pointerId: 20, clientX: 200, clientY: 20 }),
    );
    expect(document.body.classList.contains('nodus-grid-dragging')).toBe(true);

    rerender(
      <QueryClientProvider client={qc}>
        <DashboardRuntimeProvider value={runtime}>
          <DashboardGrid
            widgets={twoBanners}
            globalPeriod="30d"
            isEditing={false}
            selectedId={null}
            onLayoutChange={onLayoutChange}
            onSelect={vi.fn()}
            onDuplicate={vi.fn()}
            onRemove={vi.fn()}
          />
        </DashboardRuntimeProvider>
      </QueryClientProvider>,
    );
    expect(document.body.classList.contains('nodus-grid-dragging')).toBe(false);
    expect(onLayoutChange).not.toHaveBeenCalled();
  });
});
