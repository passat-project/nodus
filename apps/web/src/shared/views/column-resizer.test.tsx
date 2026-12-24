// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ColumnResizer } from './column-resizer.js';
import { uiPx } from '../ui/ui-scale.js';

/** Ручка ширины колонки (#843, #1490): drag-цикл, отмена, двойной клик и клавиатура. */

afterEach(() => {
  cleanup();
  document.body.style.userSelect = '';
  document.body.style.cursor = '';
});

describe('ColumnResizer', () => {
  it('pointercancel отменяет ресайз, снимает слушатели и восстанавливает body', () => {
    const onResize = vi.fn();
    const onResizeStart = vi.fn();
    const onResizeEnd = vi.fn();
    render(
      <ColumnResizer
        width={200}
        minWidth={80}
        onResize={onResize}
        onResizeStart={onResizeStart}
        onResizeEnd={onResizeEnd}
      />,
    );
    const handle = screen.getByRole('separator');

    fireEvent.pointerDown(handle, { clientX: 200 });
    expect(onResizeStart).toHaveBeenCalledTimes(1);
    expect(document.body.style.cursor).toBe('col-resize');

    fireEvent.pointerMove(window, { clientX: 250 });
    expect(onResize).toHaveBeenLastCalledWith(250);

    fireEvent.pointerCancel(window);
    expect(onResizeEnd).toHaveBeenCalledWith(null);
    expect(document.body.style.cursor).toBe('');

    fireEvent.pointerMove(window, { clientX: 400 });
    expect(onResize).toHaveBeenCalledTimes(1);
  });

  it('pointerup передаёт финальную ширину при сдвиге и null при клике без сдвига', () => {
    const onResize = vi.fn();
    const onResizeEnd = vi.fn();
    render(
      <ColumnResizer
        width={200}
        minWidth={80}
        maxWidth={400}
        onResize={onResize}
        onResizeEnd={onResizeEnd}
      />,
    );
    const handle = screen.getByRole('separator');

    // Клик без движения мыши (как при двойном клике) не коммитит старую ширину.
    fireEvent.pointerDown(handle, { clientX: 200 });
    fireEvent.pointerUp(window);
    expect(onResize).not.toHaveBeenCalled();
    expect(onResizeEnd).toHaveBeenLastCalledWith(null);

    // Перетаскивание влево коммитит итоговую ширину в пределах minWidth..maxWidth.
    fireEvent.pointerDown(handle, { clientX: 200 });
    fireEvent.pointerMove(window, { clientX: 140 });
    fireEvent.pointerUp(window);
    expect(onResize).toHaveBeenLastCalledWith(140);
    expect(onResizeEnd).toHaveBeenLastCalledWith(140);
  });

  it('снимает слушатели при размонтировании во время активного drag', () => {
    const onResize = vi.fn();
    const { unmount } = render(<ColumnResizer width={200} minWidth={80} onResize={onResize} />);
    const handle = screen.getByRole('separator');

    fireEvent.pointerDown(handle, { clientX: 200 });
    expect(document.body.style.cursor).toBe('col-resize');
    unmount();
    expect(document.body.style.cursor).toBe('');

    fireEvent.pointerMove(window, { clientX: 260 });
    expect(onResize).not.toHaveBeenCalled();
  });

  it('игнорирует правый и средний клик мыши (не вешает cursor и не запускает drag)', () => {
    const onResize = vi.fn();
    const onResizeStart = vi.fn();
    render(
      <ColumnResizer width={200} minWidth={80} onResize={onResize} onResizeStart={onResizeStart} />,
    );
    const handle = screen.getByRole('separator');

    fireEvent.pointerDown(handle, { clientX: 200, button: 2 });
    fireEvent.pointerDown(handle, { clientX: 200, button: 1 });
    fireEvent.pointerMove(window, { clientX: 260 });
    expect(onResizeStart).not.toHaveBeenCalled();
    expect(onResize).not.toHaveBeenCalled();
    expect(document.body.style.cursor).toBe('');
  });

  it('поддерживает двойной клик и клавиатуру (←/→/Enter)', () => {
    const onResize = vi.fn();
    const onAutoFit = vi.fn();
    render(
      <ColumnResizer
        width={200}
        minWidth={80}
        maxWidth={400}
        onResize={onResize}
        onAutoFit={onAutoFit}
      />,
    );
    const handle = screen.getByRole('separator');

    fireEvent.doubleClick(handle);
    expect(onAutoFit).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    expect(onResize).toHaveBeenLastCalledWith(Math.round(200 - uiPx(8)));

    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(onResize).toHaveBeenLastCalledWith(Math.round(200 + uiPx(8)));

    fireEvent.keyDown(handle, { key: 'Enter' });
    expect(onAutoFit).toHaveBeenCalledTimes(2);
  });

  it('Shift + drag и Shift + стрелки передают флаг перераспределения с соседом (#1836)', () => {
    const onResize = vi.fn();
    const onResizeEnd = vi.fn();
    render(
      <ColumnResizer
        width={200}
        minWidth={80}
        maxWidth={500}
        isLast
        onResize={onResize}
        onResizeEnd={onResizeEnd}
      />,
    );
    const handle = screen.getByRole('separator');
    expect(handle.className).toContain('right-0');

    fireEvent.pointerDown(handle, { clientX: 200, shiftKey: true });
    fireEvent.pointerMove(window, { clientX: 260, shiftKey: true });
    fireEvent.pointerUp(window);
    expect(onResize).toHaveBeenLastCalledWith(260, { shiftKey: true });
    expect(onResizeEnd).toHaveBeenLastCalledWith(260, { shiftKey: true });

    fireEvent.keyDown(handle, { key: 'ArrowRight', shiftKey: true });
    expect(onResize).toHaveBeenLastCalledWith(Math.round(200 + uiPx(8)), { shiftKey: true });
  });

  it('автоскроллит таблицу при удержании ручки у правого края во время drag (#1836)', () => {
    const onResize = vi.fn();
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal('cancelAnimationFrame', () => frames.splice(0));

    let scrollLeft = 0;
    const { container } = render(
      <div role="table">
        <ColumnResizer width={200} minWidth={80} maxWidth={1600} onResize={onResize} />
      </div>,
    );
    const tableEl = container.querySelector<HTMLElement>('[role="table"]')!;
    Object.defineProperties(tableEl, {
      scrollLeft: {
        configurable: true,
        get: () => scrollLeft,
        set: (v: number) => {
          scrollLeft = Math.max(0, v);
        },
      },
      getBoundingClientRect: {
        configurable: true,
        value: () => ({ left: 0, right: 500, top: 0, bottom: 400, width: 500, height: 400 }),
      },
    });
    const handle = screen.getByRole('separator');

    try {
      fireEvent.pointerDown(handle, { clientX: 400 });
      // Подводим курсор к самому правому краю (x = 495 > 500 - 40).
      fireEvent.pointerMove(window, { clientX: 495 });
      expect(frames.length).toBeGreaterThan(0);
      const cb = frames.shift()!;
      cb(performance.now() + 20);
      expect(scrollLeft).toBeGreaterThan(0);
      expect(onResize.mock.calls.at(-1)?.[0]).toBeGreaterThan(295);
      fireEvent.pointerUp(window);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('для закреплённой колонки (isPinned) не включает автоскролл, а blur отменяет drag (#1836)', () => {
    const onResize = vi.fn();
    const onResizeEnd = vi.fn();
    let scrollLeft = 180;
    const { container } = render(
      <div role="table">
        <ColumnResizer
          width={240}
          minWidth={80}
          maxWidth={1600}
          isPinned
          onResize={onResize}
          onResizeEnd={onResizeEnd}
        />
      </div>,
    );
    const tableEl = container.querySelector<HTMLElement>('[role="table"]')!;
    Object.defineProperties(tableEl, {
      scrollLeft: {
        configurable: true,
        get: () => scrollLeft,
        set: (v: number) => {
          scrollLeft = Math.max(0, v);
        },
      },
      getBoundingClientRect: {
        configurable: true,
        value: () => ({ left: 0, right: 500, top: 0, bottom: 400, width: 500, height: 400 }),
      },
    });
    const handle = screen.getByRole('separator');

    fireEvent.pointerDown(handle, { clientX: 240 });
    // Внешнее изменение scrollLeft не должно схлопывать закреплённую колонку.
    scrollLeft = 0;
    fireEvent.pointerMove(window, { clientX: 260 });
    expect(onResize).toHaveBeenLastCalledWith(260);

    // Потеря фокуса окна отменяет drag и очищает курсор.
    fireEvent.blur(window);
    expect(document.body.style.cursor).toBe('');
    expect(onResizeEnd).toHaveBeenLastCalledWith(null);

    // Клавиатурные стрелки предотвращают параллельный горизонтальный скролл таблицы.
    const arrowEvt = new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    });
    handle.dispatchEvent(arrowEvt);
    expect(arrowEvt.defaultPrevented).toBe(true);
  });
});
