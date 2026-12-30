// @vitest-environment jsdom
import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ConversationListItem } from '@nodus/contracts';

import { useProjectSpaceTargetNav } from './use-project-space-target-nav.js';

describe('useProjectSpaceTargetNav — повторный переход по targetNavNonce (#2052)', () => {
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
});
