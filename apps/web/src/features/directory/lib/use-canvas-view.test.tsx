// @vitest-environment jsdom
import { useRef } from 'react';
import { createPortal } from 'react-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

import { useCanvasView } from './use-canvas-view.js';

/** Жесты канваса структуры (#768, #1483): Ctrl+колесо — зум, колесо — панорама,
 *  зажатая ЛКМ по пустому месту или по карточке (после порога > 5 px) — панорама. */

function Probe() {
  const ref = useRef<HTMLDivElement>(null);
  const { view, handlers } = useCanvasView(ref);
  return (
    <div
      ref={ref}
      data-testid="canvas"
      data-zoom={view.zoom}
      data-x={view.x}
      data-y={view.y}
      {...handlers}
    />
  );
}

function ProbeWithPortal() {
  const ref = useRef<HTMLDivElement>(null);
  const { view, handlers } = useCanvasView(ref);
  return (
    <div ref={ref} data-testid="portal-canvas" data-x={view.x} data-y={view.y} {...handlers}>
      {createPortal(<div data-testid="portal-item" />, document.body)}
    </div>
  );
}

afterEach(() => {
  cleanup();
});

describe('useCanvasView (#768)', () => {
  it('Ctrl+колесо приближает, обычное колесо двигает полотно', () => {
    render(<Probe />);
    const canvas = screen.getByTestId('canvas');

    fireEvent.wheel(canvas, { deltaY: -200, ctrlKey: true });
    expect(Number(canvas.dataset.zoom)).toBeGreaterThan(1);

    fireEvent.wheel(canvas, { deltaY: 30, deltaX: 10 });
    expect(canvas.dataset.x).toBe('-10');
    expect(canvas.dataset.y).toBe('-30');
  });

  it('ЛКМ по пустому месту и перетаскивание за карточку (> 5 px) двигают полотно, а короткий клик и ручка drag — нет', () => {
    render(<Probe />);
    const canvas = screen.getByTestId('canvas');

    fireEvent.pointerDown(canvas, { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 60, clientY: 40 });
    fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 60, clientY: 40 });
    expect(canvas.dataset.x).toBe('50');
    expect(canvas.dataset.y).toBe('30');

    // Короткий клик (< 5 px) по карточке не двигает полотно и не гасит click.
    const card = document.createElement('button');
    card.setAttribute('data-tree-node', 'x');
    let cardClicks = 0;
    card.addEventListener('click', () => {
      cardClicks += 1;
    });
    canvas.append(card);
    fireEvent.pointerDown(card, { button: 0, pointerId: 2, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(canvas, { pointerId: 2, clientX: 12, clientY: 11 });
    fireEvent.pointerUp(canvas, { pointerId: 2, clientX: 12, clientY: 11 });
    fireEvent.click(card);
    expect(canvas.dataset.x).toBe('50');
    expect(cardClicks).toBe(1);

    // Потянули за карточку дальше 5 px — полотно едет, а случайный click по карточке подавляется.
    fireEvent.pointerDown(card, { button: 0, pointerId: 6, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(canvas, { pointerId: 6, clientX: 110, clientY: 60 });
    fireEvent.pointerUp(canvas, { pointerId: 6, clientX: 110, clientY: 60 });
    fireEvent.click(card);
    expect(canvas.dataset.x).toBe('150');
    expect(canvas.dataset.y).toBe('80');
    expect(cardClicks).toBe(1);

    // Ручка перетаскивания карточки [data-drag-handle] не запускает панораму полотна.
    const handle = document.createElement('button');
    handle.setAttribute('data-drag-handle', 'x');
    card.append(handle);
    fireEvent.pointerDown(handle, { button: 0, pointerId: 7, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(canvas, { pointerId: 7, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(canvas, { pointerId: 7, clientX: 100, clientY: 100 });
    expect(canvas.dataset.x).toBe('150');
  });

  it('портал (меню «⋯» панели) не начинает панораму и не забирает клик', () => {
    render(<ProbeWithPortal />);
    const canvas = screen.getByTestId('portal-canvas');
    const item = screen.getByTestId('portal-item');

    fireEvent.pointerDown(item, { button: 0, pointerId: 3, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(canvas, { pointerId: 3, clientX: 80, clientY: 60 });
    fireEvent.pointerUp(canvas, { pointerId: 3, clientX: 80, clientY: 60 });

    expect(canvas.dataset.x).toBe('0');
    expect(canvas.dataset.y).toBe('0');
  });

  it('жест по полотну снимает фокус с полей ВНЕ канваса (поиск структуры)', () => {
    render(
      <>
        <input data-testid="search" />
        <Probe />
      </>,
    );
    const search = screen.getByTestId('search') as HTMLInputElement;
    const canvas = screen.getByTestId('canvas');

    // Клик/панорама по пустому месту — поле поиска перестаёт быть активным.
    search.focus();
    fireEvent.pointerDown(canvas, { button: 0, pointerId: 4, clientX: 5, clientY: 5 });
    expect(document.activeElement).not.toBe(search);

    // Колесо по полотну — тоже работа с канвасом.
    search.focus();
    fireEvent.wheel(canvas, { deltaY: 20 });
    expect(document.activeElement).not.toBe(search);

    // Клик по карточке (её собственное действие) фокус не трогает.
    search.focus();
    const card = document.createElement('button');
    card.setAttribute('data-tree-node', 'y');
    canvas.append(card);
    fireEvent.pointerDown(card, { button: 0, pointerId: 5, clientX: 1, clientY: 1 });
    expect(document.activeElement).toBe(search);
  });
});
