// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const toastMock = vi.hoisted(() => vi.fn());

vi.mock('sonner', () => ({
  toast: toastMock,
}));

interface GuardState {
  nodusExitRoot?: boolean;
  nodusExitGuard?: boolean;
  nodusOverlay?: boolean;
}

type Sub = (arg: {
  location: { href: string; state: GuardState };
  action: { type: string };
}) => void;

/** Мини-история для проверки защиты корневого экрана от случайного выхода. */
function createHistory(initialHref = '/chat') {
  const subs = new Set<Sub>();
  const stack: Array<{ href: string; state: GuardState }> = [{ href: initialHref, state: {} }];
  return {
    get location() {
      return stack[stack.length - 1]!;
    },
    get depth() {
      return stack.length;
    },
    replace: vi.fn((href: string, state: GuardState) => {
      stack[stack.length - 1] = { href, state };
    }),
    push: vi.fn((href: string, state: GuardState) => {
      stack.push({ href, state });
    }),
    flush: vi.fn(),
    back: vi.fn(() => {
      if (stack.length > 1) stack.pop();
      const loc = stack[stack.length - 1]!;
      subs.forEach((fn) => fn({ location: loc, action: { type: 'BACK' } }));
    }),
    subscribe: (fn: Sub) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}

const historyRef = { current: createHistory() };

vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({ history: historyRef.current }),
}));

import { useMobileExitGuard } from './mobile-exit-guard.js';

function GuardHost({ enabled = true }: { enabled?: boolean }) {
  useMobileExitGuard(enabled);
  return null;
}

describe('useMobileExitGuard', () => {
  beforeEach(() => {
    toastMock.mockReset();
    historyRef.current = createHistory('/chat');
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('ставит якорь на первом касании, перехватывает «Назад» на корне с тостом и восстанавливается при новом касании', () => {
    render(<GuardHost enabled />);
    expect(historyRef.current.depth).toBe(1);

    // Реальное касание экрана ставит nodusExitRoot + nodusExitGuard поверх корня.
    act(() => {
      document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(historyRef.current.depth).toBe(2);
    expect(historyRef.current.location.state.nodusExitGuard).toBe(true);

    // Повторное касание не плодит лишние записи в истории.
    act(() => {
      document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(historyRef.current.depth).toBe(2);

    // «Назад» на корне: вкладка не закрылась, показан тост подтверждения выхода.
    act(() => {
      historyRef.current.back();
    });
    expect(historyRef.current.depth).toBe(1);
    expect(historyRef.current.location.state.nodusExitRoot).toBe(true);
    expect(toastMock).toHaveBeenCalledWith(
      ui.mobile.nav.backAgainToExit,
      expect.objectContaining({ id: 'mobile-exit-guard' }),
    );

    // Новое касание экрана (пользователь остался в приложении) возвращает защиту.
    act(() => {
      document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(historyRef.current.depth).toBe(2);
    expect(historyRef.current.location.state.nodusExitGuard).toBe(true);
  });

  it('не вмешивается при enabled=false и при открытом оверлее', () => {
    const { rerender } = render(<GuardHost enabled={false} />);
    document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(historyRef.current.push).not.toHaveBeenCalled();

    const sheet = document.createElement('div');
    sheet.setAttribute('data-slot', 'sheet-content');
    sheet.dataset.state = 'open';
    document.body.appendChild(sheet);

    rerender(<GuardHost enabled />);
    document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(historyRef.current.push).not.toHaveBeenCalled();
  });
});
