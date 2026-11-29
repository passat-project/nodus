// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ui } from '@nodus/contracts';

import { ChatHostNavigationContext } from './chat-host.js';
import { useJumpStore } from './jump-store.js';
import { useVaultJump, withThreadMark } from './use-vault-jump.js';

afterEach(() => useJumpStore.setState({ target: null }));

function hostWith(openConversation: (id: string, thread: string | null) => void) {
  return ({ children }: { children: ReactNode }) =>
    createElement(ChatHostNavigationContext.Provider, { value: { openConversation } }, children);
}

describe('useVaultJump — переход из панели вложений (#1093)', () => {
  it('файл из обсуждения: открывает окно обсуждения и ставит прыжок к ответу', () => {
    const openConversation = vi.fn();
    const { result } = renderHook(() => useVaultJump(), {
      wrapper: hostWith(openConversation),
    });

    result.current('c1', 'm1', 'root-1');

    expect(openConversation).toHaveBeenCalledWith('c1', 'root-1');
    expect(useJumpStore.getState().target).toMatchObject({
      conversationId: 'c1',
      messageId: 'm1',
      threadRootId: 'root-1',
    });
  });

  it('файл из ленты: только прыжок, окно треда не открывается', () => {
    const openConversation = vi.fn();
    const { result } = renderHook(() => useVaultJump(), {
      wrapper: hostWith(openConversation),
    });

    result.current('c1', 'm2', null);

    expect(openConversation).not.toHaveBeenCalled();
    expect(useJumpStore.getState().target).toMatchObject({ messageId: 'm2', threadRootId: null });
  });

  it('отметка «в обсуждении» — только у ответов треда', () => {
    expect(withThreadMark('Иван · 12 нояб.', 'root-1')).toBe(
      `Иван · 12 нояб. · ${ui.chat.vaultInThread}`,
    );
    expect(withThreadMark('', 'root-1')).toBe(ui.chat.vaultInThread);
    expect(withThreadMark('Иван', null)).toBe('Иван');
  });
});
