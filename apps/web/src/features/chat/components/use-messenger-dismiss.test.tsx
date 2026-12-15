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

  it('внутри SliderPanel ([role=dialog]) Escape не дублирует закрытие; в dormant-режиме [×] сбрасывает только тред', () => {
    const onBackToList = vi.fn();
    const onCloseThread = vi.fn();
    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    const inner = document.createElement('div');
    dialog.appendChild(inner);
    document.body.appendChild(dialog);
    const containerRef = { current: inner };

    const { rerender } = renderHook(
      ({ dormant, threadRootId }: { dormant: boolean; threadRootId: string | null }) =>
        useMessengerDismiss({
          containerRef,
          tab: 'chats',
          conversationId: 'conv-1',
          threadRootId,
          onBackToList,
          onCloseThread,
          dormant,
        }),
      { initialProps: { dormant: false, threadRootId: null as string | null } },
    );

    // Внутри SliderPanel Escape принадлежит слайдеру — onBackToList не дёргается.
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    });
    expect(onBackToList).not.toHaveBeenCalled();

    // В dormant (поверх мессенджера открыта задача) закрытие окна [×] не закрывает чужую карточку.
    rerender({ dormant: true, threadRootId: 'root-1' });
    act(() => setShellVisible(false));
    expect(onBackToList).not.toHaveBeenCalled();
    expect(onCloseThread).toHaveBeenCalledTimes(1);
  });

  it('Escape в текстовом input или при открытой боковой панели не закрывает беседу', () => {
    const onBackToList = vi.fn();
    const root = document.createElement('div');
    const input = document.createElement('input');
    root.appendChild(input);
    document.body.appendChild(root);
    const containerRef = { current: root };

    renderHook(() =>
      useMessengerDismiss({
        containerRef,
        tab: 'chats',
        conversationId: 'conv-1',
        threadRootId: null,
        onBackToList,
      }),
    );

    // 1. Escape из поля поиска чатов/участников.
    act(() => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    expect(onBackToList).not.toHaveBeenCalled();

    // 2. Escape при открытой боковой панели «О чате».
    const sidePanel = document.createElement('div');
    sidePanel.setAttribute('data-chat-side-panel-open', 'true');
    root.appendChild(sidePanel);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    });
    expect(onBackToList).not.toHaveBeenCalled();

    // 3. Панель закрылась — теперь Escape закрывает беседу и ставит preventDefault().
    sidePanel.remove();
    const esc = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    act(() => {
      window.dispatchEvent(esc);
    });
    expect(esc.defaultPrevented).toBe(true);
    expect(onBackToList).toHaveBeenCalledTimes(1);
  });
});
