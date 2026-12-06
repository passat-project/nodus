import { describe, expect, it, vi } from 'vitest';

import { TaskChatConfidentialFileAccess } from './task-chat-confidential-file-access.js';

describe('TaskChatConfidentialFileAccess (ADR-0050, #1264)', () => {
  it('запрещает извлечение текста (textDenied) для вложений беседы конфиденциальной/удалённой задачи', async () => {
    const files = {
      taskIdsByFileId: vi.fn(async () => ['task-1']),
    };
    const taskChat = {
      confidentialTaskIds: vi.fn(async () => new Set(['task-1'])),
    };
    const contributor = new TaskChatConfidentialFileAccess(files as never, taskChat as never);

    expect(await contributor.check('file-1')).toEqual({
      canView: false,
      canEdit: false,
      textDenied: true,
    });
    expect(await contributor.isTextDenied('file-1')).toBe(true);
  });

  it('пропускает файлы обычных задач и файлы вне чатов задач', async () => {
    const files = {
      taskIdsByFileId: vi.fn().mockResolvedValueOnce(['task-open']).mockResolvedValueOnce([]),
    };
    const taskChat = {
      confidentialTaskIds: vi.fn(async () => new Set<string>()),
    };
    const contributor = new TaskChatConfidentialFileAccess(files as never, taskChat as never);

    expect(await contributor.check('file-open')).toBeNull();
    expect(await contributor.isTextDenied('file-other')).toBe(false);
    expect(taskChat.confidentialTaskIds).toHaveBeenCalledTimes(1);
  });
});
