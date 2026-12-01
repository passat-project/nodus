// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { useChatWidth } from './use-chat-width.js';

/** Перегородка карточки: память ширины + ПОТОЛОК (#750 — профиль слева не
 *  уже минимума данных): коммит на pointerup не копит «мертвый ход» — в
 *  память ложится эффективная ширина. */

const STORE_KEY = 'nodus-card-chat-w-v2';

function Probe({
  ceiling,
  floor = 420,
  shrink = 0,
}: {
  ceiling?: number;
  floor?: number;
  shrink?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { chatW, onDividerDown } = useChatWidth(ref, shrink, floor, ceiling);
  return (
    <div>
      <div
        ref={ref}
        data-testid="column"
        style={{
          width: Math.max(floor, Math.min(chatW - shrink, ceiling ?? Number.POSITIVE_INFINITY)),
        }}
      />
      <div data-testid="divider" onPointerDown={onDividerDown} />
      <span data-testid="width">{chatW}</span>
    </div>
  );
}

function drag(divider: HTMLElement, from: number, to: number) {
  act(() => {
    fireEvent.pointerDown(divider, { clientX: from });
  });
  act(() => {
    fireEvent.pointerMove(window, { clientX: to });
  });
  act(() => {
    fireEvent.pointerUp(window);
  });
}

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe('useChatWidth — потолок ширины колонки (#750)', () => {
  it('без потолка память берёт вытянутую ширину (клэмп вьюпорта)', () => {
    render(<Probe />);
    // jsdom: 1024 * 0.85 = 870 — предел вьюпорта.
    drag(screen.getByTestId('divider'), 500, 100);
    expect(screen.getByTestId('width').textContent).toBe('870');
    expect(localStorage.getItem(STORE_KEY)).toBe('870');
  });

  it('потолок съедает излишек: в память пишется эффективная ширина', () => {
    render(<Probe ceiling={700} />);
    drag(screen.getByTestId('divider'), 500, 100);
    expect(screen.getByTestId('width').textContent).toBe('700');
    expect(localStorage.getItem(STORE_KEY)).toBe('700');
  });

  it('pointercancel завершает drag: ширина коммитится, дальше курсор её не тянет (#843)', () => {
    render(<Probe />);
    const divider = screen.getByTestId('divider');
    act(() => {
      fireEvent.pointerDown(divider, { clientX: 500 });
    });
    act(() => {
      fireEvent.pointerMove(window, { clientX: 100 });
    });
    act(() => {
      fireEvent.pointerCancel(window);
    });
    const width = screen.getByTestId('width').textContent;
    expect(width).toBe('870');
    expect(localStorage.getItem(STORE_KEY)).toBe('870');

    act(() => {
      fireEvent.pointerMove(window, { clientX: 500 });
    });
    expect(screen.getByTestId('width').textContent).toBe(width);
  });

  it('старт drag — от отрисованной ширины: узкий потолок не даёт «мёртвого хода» (#814)', async () => {
    localStorage.setItem(STORE_KEY, '850');
    render(<Probe ceiling={468} floor={350} />);
    const divider = screen.getByTestId('divider');
    act(() => {
      fireEvent.pointerDown(divider, { clientX: 500 });
    });
    act(() => {
      fireEvent.pointerMove(window, { clientX: 510 });
    });
    // Кадр drag: от 468 (рендер), а не от 850 (память) — сразу 458.
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect((screen.getByTestId('column') as HTMLElement).style.width).toBe('458px');
    act(() => {
      fireEvent.pointerUp(window);
    });
    expect(screen.getByTestId('width').textContent).toBe('458');
  });

  it('открытая панель: старт учитывает floor + shrink, без мёртвого хода (#814)', async () => {
    localStorage.setItem(STORE_KEY, '600');
    render(<Probe ceiling={800} floor={350} shrink={300} />);
    const divider = screen.getByTestId('divider');
    act(() => {
      fireEvent.pointerDown(divider, { clientX: 500 });
    });
    act(() => {
      fireEvent.pointerMove(window, { clientX: 490 });
    });
    // Рендер 350 (пол), старт-квота 350+300=650: первый кадр уже 360 ленты,
    // а не 350 с «мёртвыми» 50px.
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect((screen.getByTestId('column') as HTMLElement).style.width).toBe('360px');
    act(() => {
      fireEvent.pointerUp(window);
    });
    expect(screen.getByTestId('width').textContent).toBe('660');
  });
});
