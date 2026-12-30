// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectNode, ProjectNodeSummaryItem } from '@nodus/contracts';

const mockChat = vi.hoisted(() => ({
  nodesSummary: { items: [] as ProjectNodeSummaryItem[] },
  generalChat: { id: 'conv-general' } as { id: string } | null | undefined,
  channelConv: { id: 'conv-channel' } as { id: string } | null | undefined,
  generalChatEnabledCalls: [] as boolean[],
  focusHandler: null as ((nodeId: string) => void) | null,
}));

vi.mock('../../../../shared/chat/project-space-queries.js', () => ({
  useProjectNodesSummary: (_projectId: string, enabled: boolean) => ({
    data: enabled ? mockChat.nodesSummary : undefined,
  }),
  useProjectChatConversation: (_projectId: string, enabled: boolean) => {
    mockChat.generalChatEnabledCalls.push(enabled);
    return { data: enabled ? mockChat.generalChat : undefined };
  },
}));

vi.mock('../../../../shared/chat/chat-queries.js', () => ({
  useProjectConversation: (_projectId: string, enabled: boolean) => ({
    data: enabled ? mockChat.channelConv : undefined,
  }),
}));

vi.mock('../../../../shared/lib/card-bridge.js', () => ({
  subscribeProjectFolderFocus: (_projectId: string, cb: (nodeId: string) => void) => {
    mockChat.focusHandler = cb;
    return () => {
      mockChat.focusHandler = null;
    };
  },
}));

import {
  takeMessengerConversation,
  takeMessengerProjectFolder,
} from '../../../../shared/chat/messenger-nav.js';
import type { StructureRow } from './structure-tree.js';
import { useStructureFolderChat, useStructureFolderReveal } from './use-structure-folder-extras.js';

const PROJ = '00000000-0000-4000-8000-000000000101';
const NODE_ROOT = '00000000-0000-4000-8000-000000000201';
const NODE_CHILD = '00000000-0000-4000-8000-000000000202';

const makeNode = (id: string, parentId: string | null): ProjectNode =>
  ({ id, parentId, name: id, kindId: 'k-1', order: 0 }) as unknown as ProjectNode;

describe('useStructureFolderChat и useStructureFolderReveal (#2068)', () => {
  beforeEach(() => {
    mockChat.nodesSummary = { items: [] };
    mockChat.generalChat = { id: 'conv-general' };
    mockChat.channelConv = { id: 'conv-channel' };
    mockChat.generalChatEnabledCalls = [];
    mockChat.focusHandler = null;
  });

  afterEach(() => {
    cleanup();
    takeMessengerProjectFolder(PROJ);
  });

  it('открывает существующую беседу папки напрямую, а пустую ленивую — через staging якоря проекта', () => {
    mockChat.nodesSummary = {
      items: [
        {
          nodeId: NODE_ROOT,
          conversationId: 'conv-node-1',
          unread: { urgent: 0, important: 0, normal: 2, quiet: 0 },
          lastActivityAt: null,
          messageCount: 2,
          following: true,
        },
      ],
    };
    const openCard = vi.fn();
    const { result } = renderHook(() => useStructureFolderChat(PROJ, true, openCard));
    expect(result.current.canOpenChat).toBe(true);
    expect(result.current.summaryByNodeId.get(NODE_ROOT)?.conversationId).toBe('conv-node-1');

    // Существующая беседа папки открывается напрямую.
    act(() => result.current.openFolderChat(makeNode(NODE_ROOT, null)));
    expect(openCard).toHaveBeenCalledWith({ kind: 'messenger', id: 'conv-node-1' });
    expect(takeMessengerConversation('conv-node-1')).toBe(true);

    // Пустая ленивая папка без conversationId открывается через якорь канала + staging папки
    // (общий чат при наличии канала не поллится).
    expect(mockChat.generalChatEnabledCalls.every((v) => v === false)).toBe(true);
    act(() => result.current.openFolderChat(makeNode(NODE_CHILD, NODE_ROOT)));
    expect(openCard).toHaveBeenCalledWith({ kind: 'messenger', id: 'conv-channel' });
    expect(takeMessengerProjectFolder(PROJ)).toEqual({
      projectId: PROJ,
      nodeId: NODE_CHILD,
      anchorConversationId: 'conv-channel',
    });
  });

  it('сохраняет стабильную ссылку openFolderChat без stale closure при догрузке якоря после nodesSummary', () => {
    mockChat.channelConv = undefined;
    mockChat.generalChat = undefined;
    const openCard = vi.fn();
    const { result, rerender } = renderHook(() => useStructureFolderChat(PROJ, true, openCard));
    const initialHandler = result.current.openFolderChat;

    // Якорь канала догрузился позже: ссылка обработчика остаётся прежней, но читает свежий якорь.
    mockChat.channelConv = { id: 'conv-channel-late' };
    rerender();
    expect(result.current.openFolderChat).toBe(initialHandler);

    act(() => initialHandler(makeNode(NODE_CHILD, null)));
    expect(openCard).toHaveBeenCalledWith({ kind: 'messenger', id: 'conv-channel-late' });
    expect(takeMessengerProjectFolder(PROJ)).toEqual({
      projectId: PROJ,
      nodeId: NODE_CHILD,
      anchorConversationId: 'conv-channel-late',
    });
  });

  it('для не-участника проекта выключает canOpenChat и не открывает мессенджер без якоря', () => {
    mockChat.generalChat = null;
    mockChat.channelConv = null;
    const openCard = vi.fn();
    const { result } = renderHook(() => useStructureFolderChat(PROJ, false, openCard));
    expect(result.current.canOpenChat).toBe(false);
    act(() => result.current.openFolderChat(makeNode(NODE_CHILD, null)));
    expect(openCard).not.toHaveBeenCalled();
  });

  it('useStructureFolderReveal раскрывает свёрнутых предков, открывает свойства и скроллит к целевой папке', () => {
    const rootNode = makeNode(NODE_ROOT, null);
    const childNode = makeNode(NODE_CHILD, NODE_ROOT);
    let collapsed: ReadonlySet<string> = new Set([NODE_ROOT]);
    const setCollapsed = vi.fn(
      (updater: ReadonlySet<string> | ((p: ReadonlySet<string>) => ReadonlySet<string>)) => {
        collapsed = typeof updater === 'function' ? updater(collapsed) : updater;
      },
    );
    const setPropertiesId = vi.fn();
    const setActiveNodeId = vi.fn();
    const scrollTo = vi.fn();
    const containerRef = {
      current: { clientHeight: 300, scrollTo } as unknown as HTMLDivElement,
    };
    const treeRows = [
      { kind: 'node', node: rootNode },
      { kind: 'node', node: childNode },
    ] as unknown as StructureRow[];

    renderHook(() =>
      useStructureFolderReveal({
        projectId: PROJ,
        nodes: [rootNode, childNode],
        treeRows,
        setCollapsed,
        setPropertiesId,
        setActiveNodeId,
        containerRef,
      }),
    );

    act(() => {
      mockChat.focusHandler?.(NODE_CHILD);
    });

    expect(setPropertiesId).toHaveBeenCalledWith(NODE_CHILD);
    expect(setActiveNodeId).toHaveBeenCalledWith(NODE_CHILD);
    expect(collapsed.has(NODE_ROOT)).toBe(false);
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
  });
});
