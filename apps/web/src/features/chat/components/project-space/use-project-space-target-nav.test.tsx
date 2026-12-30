// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ConversationListItem } from '@nodus/contracts';

import {
  stageMessengerProjectFolder,
  takeMessengerProjectFolder,
} from '../../../../shared/chat/messenger-nav.js';
import { SurfaceVisibilityProvider } from '../../../../shared/lib/surface-visibility.js';
import { TabContextProvider } from '../../../../shared/lib/tab-context.js';
import { useProjectSpaceTargetNav } from './use-project-space-target-nav.js';

describe('useProjectSpaceTargetNav — повторный переход и чат папки (#2052, #2068)', () => {
  it('инкремент targetNavNonce повторно открывает чат задачи в том же проекте', () => {
    const onSelectTask = vi.fn();
    const taskConv = { id: 'c-19937', type: 'task' } as unknown as ConversationListItem;

    const { rerender } = renderHook(
      (props: { targetNavNonce: number }) =>
        useProjectSpaceTargetNav({
          targetConversationId: taskConv.id,
          targetConversation: taskConv,
          targetThreadRootId: null,
          targetNavNonce: props.targetNavNonce,
          onSelectChannel: vi.fn(),
          onSelectGeneral: vi.fn(),
          onSelectFolder: vi.fn(),
          onSelectTask,
          onSelectLetter: vi.fn(),
        }),
      { initialProps: { targetNavNonce: 0 } },
    );

    expect(onSelectTask).toHaveBeenCalledTimes(1);
    expect(onSelectTask).toHaveBeenLastCalledWith('c-19937');

    // Повторный рендер с тем же nonce не переоткрывает задачу.
    rerender({ targetNavNonce: 0 });
    expect(onSelectTask).toHaveBeenCalledTimes(1);

    // Повторная пересылка (targetNavNonce: 1) принудительно возвращает пользователя к задаче.
    rerender({ targetNavNonce: 1 });
    expect(onSelectTask).toHaveBeenCalledTimes(2);
    expect(onSelectTask).toHaveBeenLastCalledWith('c-19937');
  });

  it('скрытый ProjectSpace (SurfaceVisibility=false) не перехватывает stageMessengerProjectFolder (#2068)', () => {
    const onHiddenFolder = vi.fn();
    const onVisibleFolder = vi.fn();
    const makeWrapper =
      (visible: boolean, tabId = 'tab-a') =>
      ({ children }: { children: ReactNode }) => (
        <TabContextProvider tabId={tabId} isActive={visible}>
          <SurfaceVisibilityProvider visible={visible}>{children}</SurfaceVisibilityProvider>
        </TabContextProvider>
      );

    renderHook(
      () =>
        useProjectSpaceTargetNav({
          projectId: 'p-1',
          onSelectChannel: vi.fn(),
          onSelectGeneral: vi.fn(),
          onSelectFolder: onHiddenFolder,
          onSelectTask: vi.fn(),
          onSelectLetter: vi.fn(),
        }),
      { wrapper: makeWrapper(false) },
    );

    act(() => {
      stageMessengerProjectFolder('p-1', 'node-empty', {
        tabId: 'tab-a',
        anchorConversationId: 'conv-ch',
      });
    });
    expect(onHiddenFolder).not.toHaveBeenCalled();

    // Видимый ProjectSpace в той же вкладке забирает нетронутый staging.
    renderHook(
      () =>
        useProjectSpaceTargetNav({
          projectId: 'p-1',
          onSelectChannel: vi.fn(),
          onSelectGeneral: vi.fn(),
          onSelectFolder: onVisibleFolder,
          onSelectTask: vi.fn(),
          onSelectLetter: vi.fn(),
        }),
      { wrapper: makeWrapper(true) },
    );
    expect(onVisibleFolder).toHaveBeenCalledWith('node-empty');
    expect(takeMessengerProjectFolder('p-1', 'tab-a')).toBeNull();
  });

  it('догрузка якорного anchorConversationId не откатывает уже выбранную пустую папку (#2068)', () => {
    const onSelectChannel = vi.fn();
    const onSelectFolder = vi.fn();
    const anchorConv = {
      id: 'conv-anchor',
      type: 'project_channel',
    } as unknown as ConversationListItem;

    stageMessengerProjectFolder('p-race', 'node-race', {
      anchorConversationId: 'conv-anchor',
    });

    type RaceProps = {
      targetConversationId?: string;
      targetConversation?: ConversationListItem | null;
      targetNavNonce?: number;
    };
    const { rerender } = renderHook(
      (props: RaceProps) =>
        useProjectSpaceTargetNav({
          projectId: 'p-race',
          targetConversationId: props.targetConversationId,
          targetConversation: props.targetConversation,
          targetNavNonce: props.targetNavNonce ?? 0,
          channelConvId: 'conv-anchor',
          onSelectChannel,
          onSelectGeneral: vi.fn(),
          onSelectFolder,
          onSelectTask: vi.fn(),
          onSelectLetter: vi.fn(),
        }),
      { initialProps: { targetConversationId: undefined, targetConversation: null } as RaceProps },
    );

    expect(onSelectFolder).toHaveBeenCalledWith('node-race');
    expect(onSelectChannel).not.toHaveBeenCalled();

    // Якорный канал догрузился асинхронно — выбор папки остаётся на месте.
    rerender({ targetConversationId: 'conv-anchor', targetConversation: anchorConv });
    expect(onSelectChannel).not.toHaveBeenCalled();

    // Последующий явный внешний переход на канал (новый targetNavNonce) срабатывает штатно.
    rerender({
      targetConversationId: 'conv-anchor',
      targetConversation: anchorConv,
      targetNavNonce: 1,
    });
    expect(onSelectChannel).toHaveBeenCalledTimes(1);
  });
});
