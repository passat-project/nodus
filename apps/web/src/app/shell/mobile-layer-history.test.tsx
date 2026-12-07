// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useMobileLayerHistory } from './mobile-layer-history.js';

interface MockState {
  nodusOverlay?: boolean;
  nodusOverlayDepth?: number;
}

interface MockLoc {
  href: string;
  state: MockState;
}

type Sub = (arg: { location: MockLoc; action: { type: string } }) => void;

/** Мини-история роутера с поддержкой `push`, `back` и `go(-delta)` для многоуровневых шторок. */
function createMockHistory(initialHref = '/tasks') {
  const subs = new Set<Sub>();
  const stack: MockLoc[] = [{ href: initialHref, state: {} }];
  const api = {
    get location() {
      return stack[stack.length - 1]!;
    },
    get depth() {
      return stack.length;
    },
    push: vi.fn((href: string, state: MockState) => {
      stack.push({ href, state });
    }),
    flush: vi.fn(),
    back: vi.fn(() => {
      if (stack.length > 1) stack.pop();
      const loc = stack[stack.length - 1]!;
      subs.forEach((fn) => fn({ location: loc, action: { type: 'BACK' } }));
    }),
    go: vi.fn((delta: number) => {
      const steps = Math.max(0, Math.min(stack.length - 1, -delta));
      for (let i = 0; i < steps; i += 1) stack.pop();
      const loc = stack[stack.length - 1]!;
      subs.forEach((fn) => fn({ location: loc, action: { type: 'GO' } }));
    }),
    navigateAway: (href: string) => {
      stack.push({ href, state: {} });
      subs.forEach((fn) => fn({ location: stack[stack.length - 1]!, action: { type: 'PUSH' } }));
    },
    subscribe: (fn: Sub) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
  return api;
}

const historyRef = { current: createMockHistory() };

vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({ history: historyRef.current }),
}));

/** Компонент-обёртка для монтирования `useMobileLayerHistory`. */
function LayerHost({ enabled = true }: { enabled?: boolean }) {
  useMobileLayerHistory(enabled);
  return null;
}

/** Создаёт и добавляет в DOM шторку/диалог Radix. */
function mountLayer(slot: 'sheet-content' | 'dialog-content' = 'sheet-content'): HTMLDivElement {
  const el = document.createElement('div');
  el.setAttribute('data-slot', slot);
  el.dataset.state = 'open';
  document.body.appendChild(el);
  return el;
}

describe('useMobileLayerHistory', () => {
  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('для вложенных шторок (Фильтры → Согласующие) пушит 2 записи и по «Назад» закрывает их строго по очереди без повторных pushState', async () => {
    vi.useFakeTimers();
    historyRef.current = createMockHistory('/tasks');
    render(<LayerHost enabled />);

    // Слой 1: открываются «Фильтры».
    const filters = mountLayer('sheet-content');
    await act(async () => {
      await Promise.resolve();
    });
    expect(historyRef.current.push).toHaveBeenCalledTimes(1);
    expect(historyRef.current.location.state).toEqual(
      expect.objectContaining({ nodusOverlay: true, nodusOverlayDepth: 1 }),
    );

    // Слой 2: поверх «Фильтров» открываются «Согласующие».
    const approvers = mountLayer('sheet-content');
    await act(async () => {
      await Promise.resolve();
    });
    expect(historyRef.current.push).toHaveBeenCalledTimes(2);
    expect(historyRef.current.location.state).toEqual(
      expect.objectContaining({ nodusOverlay: true, nodusOverlayDepth: 2 }),
    );

    // Имитация Radix DismissableLayer: каждый Escape закрывает ровно верхнюю шторку.
    const layers = [filters, approvers];
    const onKeyDown = vi.fn((e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const top = layers.pop();
        if (top) top.dataset.state = 'closed';
      }
    });
    document.addEventListener('keydown', onKeyDown);

    // 1-е «Назад»: закрываются только «Согласующие», новых pushState НЕ делается!
    await act(async () => {
      historyRef.current.back();
      await Promise.resolve();
      vi.advanceTimersByTime(10);
    });
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(approvers.dataset.state).toBe('closed');
    expect(filters.dataset.state).toBe('open');
    expect(historyRef.current.push).toHaveBeenCalledTimes(2);
    expect(historyRef.current.location.state.nodusOverlayDepth).toBe(1);

    // 2-е «Назад»: закрываются «Фильтры», вкладка остаётся на исходной странице.
    await act(async () => {
      historyRef.current.back();
      await Promise.resolve();
      vi.advanceTimersByTime(10);
    });
    expect(onKeyDown).toHaveBeenCalledTimes(2);
    expect(filters.dataset.state).toBe('closed');
    expect(historyRef.current.depth).toBe(1);
    document.removeEventListener('keydown', onKeyDown);
  });

  it('откатывает лишние записи при программном закрытии сразу двух шторок и сбрасывает стек при уходе на другой URL', async () => {
    vi.useFakeTimers();
    historyRef.current = createMockHistory('/chat');
    render(<LayerHost enabled />);

    const layer1 = mountLayer('dialog-content');
    const layer2 = mountLayer('sheet-content');
    await act(async () => {
      await Promise.resolve();
    });
    expect(historyRef.current.depth).toBe(3);

    // Закрываем обе шторки кнопкой «Готово» — одним history.go(-2) возвращаемся на корень без Escape.
    const onKeyDown = vi.fn();
    document.addEventListener('keydown', onKeyDown);
    layer1.dataset.state = 'closed';
    layer2.dataset.state = 'closed';
    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(10);
    });
    expect(historyRef.current.go).toHaveBeenCalledWith(-2);
    expect(historyRef.current.depth).toBe(1);
    expect(onKeyDown).not.toHaveBeenCalled();

    // Открываем шторку и уходим на другой маршрут — стек сбрасывается без Escape.
    mountLayer('sheet-content');
    await act(async () => {
      await Promise.resolve();
    });
    act(() => {
      historyRef.current.navigateAway('/tasks');
    });
    expect(onKeyDown).not.toHaveBeenCalled();
    document.removeEventListener('keydown', onKeyDown);
  });
});
