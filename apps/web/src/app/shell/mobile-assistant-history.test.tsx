// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useAssistantStore } from '../../features/assistant/model/assistant-store.js';
import { useMobileAssistantHistory } from './mobile-assistant-history.js';

interface MockState {
  nodusAssistant?: boolean;
  nodusOverlay?: boolean;
}

type Sub = (arg: {
  location: { href: string; state: MockState };
  action: { type: string };
}) => void;

/** Мини-история для проверки закрытия полноэкранного Ассистента кнопкой «Назад». */
function createHistory() {
  const subs = new Set<Sub>();
  const stack: Array<{ href: string; state: MockState }> = [{ href: '/tasks', state: {} }];
  return {
    get location() {
      return stack[stack.length - 1]!;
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

/** Хост для подключения `useMobileAssistantHistory`. */
function AssistantHistoryHost({ enabled = true }: { enabled?: boolean }) {
  useMobileAssistantHistory(enabled);
  return null;
}

describe('useMobileAssistantHistory', () => {
  beforeEach(() => {
    historyRef.current = createHistory();
    useAssistantStore.setState({ open: false });
  });

  afterEach(() => {
    cleanup();
    useAssistantStore.setState({ open: false });
  });

  it('пушит nodusAssistant при открытии и закрывает Ассистента по системной кнопке «Назад»', () => {
    render(<AssistantHistoryHost enabled />);

    act(() => {
      useAssistantStore.getState().setOpen(true);
    });
    expect(historyRef.current.push).toHaveBeenCalledWith(
      '/tasks',
      expect.objectContaining({ nodusAssistant: true }),
    );
    expect(historyRef.current.flush).toHaveBeenCalledTimes(1);

    // Вложенная шторка поверх Ассистента: выход из шторки сохраняет nodusAssistant — Ассистент остаётся открыт.
    act(() => {
      historyRef.current.push('/tasks', { nodusAssistant: true, nodusOverlay: true });
      historyRef.current.back();
    });
    expect(useAssistantStore.getState().open).toBe(true);

    // Следующее «Назад» убирает nodusAssistant — Ассистент закрывается.
    act(() => {
      historyRef.current.back();
    });
    expect(useAssistantStore.getState().open).toBe(false);
  });

  it('откатывает запись в истории при программном закрытии кнопкой X и не мешает при enabled=false', () => {
    const { rerender } = render(<AssistantHistoryHost enabled />);
    act(() => {
      useAssistantStore.getState().setOpen(true);
    });
    act(() => {
      useAssistantStore.getState().setOpen(false);
    });
    expect(historyRef.current.back).toHaveBeenCalledTimes(1);

    rerender(<AssistantHistoryHost enabled={false} />);
    act(() => {
      useAssistantStore.getState().setOpen(true);
    });
    expect(historyRef.current.push).toHaveBeenCalledTimes(1);
  });
});
