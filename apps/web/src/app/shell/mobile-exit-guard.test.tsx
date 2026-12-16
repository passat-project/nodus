// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

const toastMock = vi.hoisted(() => vi.fn());

vi.mock('sonner', () => ({
  toast: toastMock,
}));

interface GuardState {
  key?: string;
  nodusExitRoot?: boolean;
  nodusExitGuard?: boolean;
  nodusOverlay?: boolean;
  nodusMobileCard?: boolean;
}

type Sub = (arg: {
  location: { href: string; state: GuardState };
  action: { type: string };
}) => void;

/** Мини-история для проверки защиты корневого экрана от случайного выхода. */
function createHistory(initialHref = '/chat') {
  const subs = new Set<Sub>();
  let keySeq = 1;
  const stack: Array<{ href: string; state: GuardState }> = [
    { href: initialHref, state: { key: 'k-0' } },
  ];
  return {
    get location() {
      return stack[stack.length - 1]!;
    },
    get depth() {
      return stack.length;
    },
    replace: vi.fn((href: string, state: GuardState = {}) => {
      const prevKey = stack[stack.length - 1]?.state.key ?? `k-${keySeq++}`;
      const next = { href, state: { key: prevKey, ...state } };
      stack[stack.length - 1] = next;
      subs.forEach((fn) => fn({ location: next, action: { type: 'REPLACE' } }));
    }),
    push: vi.fn((href: string, state: GuardState = {}) => {
      const next = { href, state: { key: `k-${keySeq++}`, ...state } };
      stack.push(next);
      subs.forEach((fn) => fn({ location: next, action: { type: 'PUSH' } }));
    }),
    flush: vi.fn(),
    back: vi.fn(() => {
      if (stack.length > 1) stack.pop();
      const loc = stack[stack.length - 1]!;
      subs.forEach((fn) => fn({ location: loc, action: { type: 'BACK' } }));
    }),
    go: vi.fn((delta: number) => {
      if (delta < 0) {
        const steps = Math.min(stack.length - 1, Math.abs(delta));
        for (let i = 0; i < steps; i += 1) stack.pop();
      }
      const loc = stack[stack.length - 1]!;
      subs.forEach((fn) => fn({ location: loc, action: { type: 'GO' } }));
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
import {
  getMobileStackDepth,
  resetMobileStackAndNavigate,
  stripExitGuardFlags,
} from './mobile-history-stack.js';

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

  it('сохраняет nodusExitGuard при replace-переключениях корневых вкладок и не копит историю (#1619)', () => {
    render(<GuardHost enabled />);
    act(() => {
      document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(historyRef.current.depth).toBe(2);

    // 3 переключения главных разделов через replace без явного state (как делает TanStack Router).
    act(() => {
      historyRef.current.replace('/tasks', {});
      historyRef.current.replace('/letters', {});
      historyRef.current.replace('/menu', {});
    });
    expect(historyRef.current.depth).toBe(2);
    expect(historyRef.current.location.href).toBe('/menu');
    expect(historyRef.current.location.state.nodusExitGuard).toBe(true);
    expect(getMobileStackDepth()).toBe(0);

    // Первое же «Назад» сразу предлагает выйти, не гоняя обратно по 3 вкладкам.
    act(() => {
      historyRef.current.back();
    });
    expect(toastMock).toHaveBeenCalledTimes(1);
    expect(historyRef.current.location.state.nodusExitRoot).toBe(true);
  });

  it('закрывает текущий стек по одному и схлопывает его при смене корневого раздела без тоста выхода (#1619)', () => {
    render(<GuardHost enabled />);
    act(() => {
      document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });

    // Открыли 2 карточки поверх списка задач (глубина = 2).
    act(() => {
      historyRef.current.push('/tasks?cards=task:1', {
        ...stripExitGuardFlags(historyRef.current.location.state),
        nodusMobileCard: true,
      });
      historyRef.current.push('/tasks?cards=task:1,task:2', {
        ...stripExitGuardFlags(historyRef.current.location.state),
        nodusMobileCard: true,
      });
    });
    expect(getMobileStackDepth()).toBe(2);
    expect(historyRef.current.location.state.nodusExitGuard).toBeUndefined();

    // Одно «Назад» снимает только верхнюю карточку (глубина = 1), тоста выхода нет.
    act(() => {
      historyRef.current.back();
    });
    expect(getMobileStackDepth()).toBe(1);
    expect(toastMock).not.toHaveBeenCalled();

    // Переключение на «Чаты» из глубины 1 схлопывает стек до корня и заменяет URL без тоста выхода.
    const onReplace = vi.fn(() => {
      historyRef.current.replace('/chat', {});
    });
    act(() => {
      resetMobileStackAndNavigate(onReplace);
    });
    expect(onReplace).toHaveBeenCalledTimes(1);
    expect(getMobileStackDepth()).toBe(0);
    expect(historyRef.current.depth).toBe(2);
    expect(historyRef.current.location.href).toBe('/chat');
    expect(historyRef.current.location.state.nodusExitGuard).toBe(true);
    expect(toastMock).not.toHaveBeenCalled();
  });

  it('не откатывает историю дважды при быстром двойном переключении корневых вкладок во время асинхронного сброса (#1619)', () => {
    render(<GuardHost enabled />);
    act(() => {
      document.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      historyRef.current.push('/tasks?cards=task:1', {
        ...stripExitGuardFlags(historyRef.current.location.state),
        nodusMobileCard: true,
      });
    });

    // Имитируем асинхронный браузерный history.back: первый вызов ещё не доставил popstate.
    let deliverPop!: () => void;
    const origBack = historyRef.current.back;
    const asyncBack = vi.fn(() => {
      deliverPop = () => origBack();
    });
    historyRef.current.back = asyncBack;

    const firstTab = vi.fn();
    const secondTab = vi.fn(() => historyRef.current.replace('/letters', {}));
    act(() => {
      resetMobileStackAndNavigate(firstTab);
      resetMobileStackAndNavigate(secondTab);
    });

    // Откат истории был вызван ровно ОДИН раз, а не дважды!
    expect(asyncBack).toHaveBeenCalledTimes(1);
    act(() => deliverPop());
    expect(firstTab).not.toHaveBeenCalled();
    expect(secondTab).toHaveBeenCalledTimes(1);
    expect(toastMock).not.toHaveBeenCalled();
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
