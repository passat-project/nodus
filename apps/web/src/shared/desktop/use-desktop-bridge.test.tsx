// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  handlers: undefined as
    | {
        onOpenConversation: (event: {
          conversationId: string;
          threadRootId?: string | null;
          messageId?: string | null;
        }) => void;
        onOpenLetter: (event: { letterId: string }) => void;
        onOpenTask: (event: { taskId: string }) => void;
        onOpenProject: (event: { projectId: string }) => void;
        onOpenUrl: (event: { url: string }) => void;
      }
    | undefined,
  openConversationFromPush: vi.fn(),
  openExternalPortalUrl: vi.fn(),
}));

vi.mock('./desktop-bridge.js', () => ({
  isDesktopShell: () => true,
  desktopSetSuppressPopupsOnBusy: vi.fn(() => Promise.resolve()),
  bindDesktopShellEvents: (handlers: typeof h.handlers) => {
    h.handlers = handlers;
    return () => {};
  },
}));
vi.mock('../chat/chat-queries.js', () => ({
  cachedConversation: () => ({ id: 'c-task', type: 'task' }),
}));
vi.mock('../lib/tab-bridge.js', () => ({
  openConversationFromPush: h.openConversationFromPush,
  openExternalPortalUrl: h.openExternalPortalUrl,
}));

import { useDesktopBridge } from './use-desktop-bridge.js';

afterEach(() => {
  h.openConversationFromPush.mockReset();
  h.openExternalPortalUrl.mockReset();
  h.handlers = undefined;
});

describe('useDesktopBridge — попап оболочки и отмена плодилки вкладок (В2/В3 #1992)', () => {
  it('клик по пушу чата передаёт собранный url, threadRootId и messageId в openConversationFromPush', () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);
    renderHook(() => useDesktopBridge({ onOpenLetter: vi.fn() }), { wrapper });

    act(() =>
      h.handlers!.onOpenConversation({
        conversationId: 'c-task',
        threadRootId: 't-1',
        messageId: 'm-9',
      }),
    );

    expect(h.openConversationFromPush).toHaveBeenCalledExactlyOnceWith({
      conversationId: 'c-task',
      url: '/chat/c-task?tab=projects&thread=t-1',
      threadRootId: 't-1',
      messageId: 'm-9',
    });
  });

  it('внешняя ссылка nodus://open (включая /tasks?cards=…) уходит в openExternalPortalUrl без создания новой вкладки', () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);
    renderHook(() => useDesktopBridge({ onOpenLetter: vi.fn() }), { wrapper });

    const url =
      '/tasks/00000000-0000-4000-8000-0000000000a1?cards=letter:00000000-0000-4000-8000-0000000000e1';
    act(() => h.handlers!.onOpenUrl({ url }));

    expect(h.openExternalPortalUrl).toHaveBeenCalledExactlyOnceWith(url);
  });

  it('клики по попапам письма, задачи и проекта вызывают колбэки и onOpenCard (#1416)', () => {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);
    const onOpenCard = vi.fn();
    const onOpenLetter = vi.fn();
    const onOpenTask = vi.fn();
    const onOpenProject = vi.fn();
    renderHook(() => useDesktopBridge({ onOpenCard, onOpenLetter, onOpenTask, onOpenProject }), {
      wrapper,
    });

    act(() => {
      h.handlers!.onOpenLetter({ letterId: 'l-1' });
      h.handlers!.onOpenTask({ taskId: 't-1' });
      h.handlers!.onOpenProject({ projectId: 'p-1' });
    });

    expect(onOpenLetter).toHaveBeenCalledWith({ letterId: 'l-1' });
    expect(onOpenTask).toHaveBeenCalledWith({ taskId: 't-1' });
    expect(onOpenProject).toHaveBeenCalledWith({ projectId: 'p-1' });
    expect(onOpenCard).toHaveBeenNthCalledWith(1, { kind: 'letter', id: 'l-1' });
    expect(onOpenCard).toHaveBeenNthCalledWith(2, { kind: 'task', id: 't-1' });
    expect(onOpenCard).toHaveBeenNthCalledWith(3, { kind: 'project', id: 'p-1' });
  });
});
