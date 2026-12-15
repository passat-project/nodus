// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  resetAttentionForTests,
  setShellFocused,
  setShellVisible,
} from '../../../shared/attention/attention-store.js';
import { markEscapePassthrough } from '../../../shared/lib/overlay-layers.js';
import { useMessengerDismiss } from './use-messenger-dismiss.js';

describe('useMessengerDismiss (#1569)', () => {
  beforeEach(() => {
    resetAttentionForTests();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    cleanup();
    document.body.innerHTML = '';
  });

  it('закрытие окна крестиком (setShellVisible(false)) сбрасывает открытый чат, а сворачивание (setShellFocused(false)) — нет', () => {
    const onBackToList = vi.fn();
    const containerRef = { current: document.createElement('div') };
    renderHook(() =>
      useMessengerDismiss({
        containerRef,
        tab: 'chats',
        conversationId: 'conv-1',
        threadRootId: null,
        onBackToList,
      }),
    );

    act(() => setShellFocused(false));
    expect(onBackToList).not.toHaveBeenCalled();

    act(() => setShellVisible(false));
    expect(onBackToList).toHaveBeenCalledTimes(1);
  });

  it('Escape на вкладке «Чаты» закрывает активную беседу (в т.ч. при passthrough из редактора)', () => {
    const onBackToList = vi.fn();
    const containerRef = { current: document.createElement('div') };
    renderHook(() =>
      useMessengerDismiss({
        containerRef,
        tab: 'chats',
        conversationId: 'conv-1',
        threadRootId: null,
        onBackToList,
      }),
    );

    const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    event.preventDefault();
    markEscapePassthrough(event);
    act(() => {
      window.dispatchEvent(event);
    });
    expect(onBackToList).toHaveBeenCalledTimes(1);
  });

  it('Escape не срабатывает, если открыт тред или верхний диалог поверх мессенджера', () => {
    const onBackToList = vi.fn();
    const containerRef = { current: document.createElement('div') };
    const { rerender } = renderHook(
      ({ threadRootId }: { threadRootId: string | null }) =>
        useMessengerDismiss({
          containerRef,
          tab: 'chats',
          conversationId: 'conv-1',
          threadRootId,
          onBackToList,
        }),
      { initialProps: { threadRootId: 'root-1' as string | null } },
    );

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    });
    expect(onBackToList).not.toHaveBeenCalled();

    rerender({ threadRootId: null });
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.appendChild(dialog);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    });
    expect(onBackToList).not.toHaveBeenCalled();
  });
});
