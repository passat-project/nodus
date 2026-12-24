import { describe, expect, it, vi } from 'vitest';

import { ChatFileAccess } from './chat-file-access.provider.js';
import type { ChatFileConversationRow } from './chat-file-access.repository.js';

/** Собирает строку беседы задачи для тестов синхронной проверки видимости в `ChatFileAccess`. */
function taskRow(
  conversationId: string,
  taskId: string,
  projectId = 'p-1',
): ChatFileConversationRow {
  return {
    conversationId,
    role: 'member',
    type: 'task',
    projectId,
    taskId,
    entityClosed: false,
    permissions: null,
  };
}

describe('ChatFileAccess: батч canViewMany и fail-closed для бесед задач (#1714)', () => {
  it('fail-closed: при отсутствии TASK_CHAT_READER беседа задачи с taskId закрывается с deny=true', async () => {
    const repo = {
      liveConversationsByFileId: vi.fn(async () => [taskRow('task-conv-1', 'task-1', 'p-secret')]),
      hasAnyClaimedAttachment: vi.fn(async () => false),
    };
    const access = new ChatFileAccess(repo as never);

    expect(await access.check('file-1', 'u1')).toEqual({
      canView: false,
      canEdit: false,
      deny: true,
    });
  });

  it('использует батчевый canViewMany вместо поштучного canView для пачки бесед задач', async () => {
    const repo = {
      liveConversationsByFileId: vi.fn(async () => [
        taskRow('task-conv-1', 'task-1'),
        taskRow('task-conv-2', 'task-2'),
      ]),
      hasAnyClaimedAttachment: vi.fn(async () => false),
    };
    const taskChat = {
      canView: vi.fn(async () => true),
      canViewMany: vi.fn(async () => new Set(['task-1', 'task-2'])),
    };
    const roles = { effectivePermissions: vi.fn(async () => ['task.view']) };
    const access = new ChatFileAccess(repo as never, undefined, taskChat as never, roles as never);

    expect(await access.check('file-1', 'u1')).toEqual({ canView: true, canEdit: true });
    expect(taskChat.canViewMany).toHaveBeenCalledTimes(1);
    expect(taskChat.canViewMany).toHaveBeenCalledWith(['task-1', 'task-2'], {
      id: 'u1',
      permissions: ['task.view'],
    });
    expect(taskChat.canView).not.toHaveBeenCalled();
  });

  it('если canViewMany вернул отказ по одной из задач, возвращает immutable только чтение', async () => {
    const repo = {
      liveConversationsByFileId: vi.fn(async () => [
        taskRow('task-conv-1', 'task-1', 'p-secret'),
        taskRow('task-conv-2', 'task-2', 'p-open'),
      ]),
      hasAnyClaimedAttachment: vi.fn(async () => false),
    };
    const taskChat = {
      canViewMany: vi.fn(async () => new Set(['task-2'])),
    };
    const access = new ChatFileAccess(repo as never, undefined, taskChat as never);

    expect(await access.check('file-1', 'u1')).toEqual({
      canView: true,
      canEdit: false,
      deny: true,
      immutable: true,
    });
  });
});
