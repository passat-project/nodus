// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { useMobileLayerHistory } from './mobile-layer-history.js';

interface MockLoc {
  href: string;
  state: { nodusOverlay?: boolean };
}

type Sub = (arg: { location: MockLoc; action: { type: string } }) => void;

/** Мини-история роутера для проверки перехвата системной кнопки «Назад» шторками. */
function createMockHistory(initialHref = '/tasks') {
  const subs = new Set<Sub>();
  const stack: MockLoc[] = [{ href: initialHref, state: {} }];
  const api = {
    get location() {
      return stack[stack.length - 1]!;
    },
    push: vi.fn((href: string, state: { nodusOverlay?: boolean }) => {
      stack.push({ href, state });
    }),
    flush: vi.fn(),
    back: vi.fn(() => {
      if (stack.length > 1) stack.pop();
      const loc = stack[stack.length - 1]!;
      subs.forEach((fn) => fn({ location: loc, action: { type: 'BACK' } }));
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

describe('useMobileLayerHistory', () => {
  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('пушит защитную запись при открытии шторки, закрывает её по Escape при BACK и откатывает при программном закрытии', async () => {
    vi.useFakeTimers();
    historyRef.current = createMockHistory('/tasks');
    render(<LayerHost enabled />);

    const dialog = document.createElement('div');
    dialog.setAttribute('data-slot', 'dialog-content');
    dialog.dataset.state = 'open';
    document.body.appendChild(dialog);

    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(10);
    });

    expect(historyRef.current.push).toHaveBeenCalledWith(
      '/tasks',
      expect.objectContaining({ nodusOverlay: true }),
    );
    expect(historyRef.current.flush).toHaveBeenCalledTimes(1);

    // Системная кнопка «Назад» отправляет Escape для закрытия активного слоя.
    const onKeyDown = vi.fn();
    document.addEventListener('keydown', onKeyDown);
    act(() => {
      historyRef.current.back();
    });
    expect(onKeyDown).toHaveBeenCalledWith(expect.objectContaining({ key: 'Escape' }));
    document.removeEventListener('keydown', onKeyDown);

    // Снова ставим защитную запись и закрываем шторку программно — запись должна откатиться.
    await act(async () => {
      vi.advanceTimersByTime(10);
    });
    const backBefore = historyRef.current.back.mock.calls.length;
    dialog.dataset.state = 'closed';
    await act(async () => {
      await Promise.resolve();
      vi.advanceTimersByTime(10);
    });
    expect(historyRef.current.back.mock.calls.length).toBeGreaterThan(backBefore);
  });

  it('снимает защиту при переходе на другой URL и ничего не делает при enabled=false', async () => {
    vi.useFakeTimers();
    historyRef.current = createMockHistory('/chat');
    const { rerender } = render(<LayerHost enabled={false} />);
    const sheet = document.createElement('div');
    sheet.setAttribute('data-slot', 'sheet-content');
    document.body.appendChild(sheet);
    await act(async () => {
      vi.advanceTimersByTime(10);
    });
    expect(historyRef.current.push).not.toHaveBeenCalled();

    rerender(<LayerHost enabled />);
    expect(historyRef.current.push).toHaveBeenCalledTimes(1);

    const onKeyDown = vi.fn();
    document.addEventListener('keydown', onKeyDown);
    act(() => {
      historyRef.current.navigateAway('/tasks');
    });
    expect(onKeyDown).not.toHaveBeenCalled();
    document.removeEventListener('keydown', onKeyDown);
  });
});
