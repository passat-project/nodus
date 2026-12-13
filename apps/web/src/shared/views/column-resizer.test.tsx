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
});
