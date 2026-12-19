import { describe, expect, it, vi } from 'vitest';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { ConversationsWriteRepository } from './conversations-write.repository.js';

describe('ConversationsWriteRepository — удаление беседы (#1688)', () => {
  const repo = new ConversationsWriteRepository({} as never);

  it('collectDeletionSnapshot возвращает null, если беседа не найдена', async () => {
    const tx = {
      $queryRaw: vi.fn().mockResolvedValueOnce([]),
    } as unknown as TransactionClient;

    await expect(repo.collectDeletionSnapshot('c1', tx)).resolves.toBeNull();
  });

  it('collectDeletionSnapshot собирает метаданные, участников, уникальные файлы и цели обратных ссылок', async () => {
    const tx = {
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([
          {
            id: 'c1',
            type: 'group',
            title: 'Бот',
            projectId: null,
            systemKey: null,
            userMin: null,
            userMax: null,
            avatarFileId: 'avatar-1',
          },
        ])
        .mockResolvedValueOnce([{ userId: 'u1' }, { userId: 'u2' }])
        .mockResolvedValueOnce([{ fileId: 'f1' }, { fileId: 'f1' }, { fileId: 'f2' }])
        .mockResolvedValueOnce([{ entityKind: 'task', entityId: 't1' }]),
    } as unknown as TransactionClient;

    const snapshot = await repo.collectDeletionSnapshot('c1', tx);

    expect(snapshot).toEqual({
      id: 'c1',
      type: 'group',
      title: 'Бот',
      projectId: null,
      systemKey: null,
      userMin: null,
      userMax: null,
      avatarFileId: 'avatar-1',
      memberIds: ['u1', 'u2'],
      fileIds: ['f1', 'f2'],
      backlinkTargets: [{ entityKind: 'task', entityId: 't1' }],
    });
  });

  it('deleteConversationCascade сбрасывает самоссылки и удаляет беседу', async () => {
    const $executeRaw = vi.fn().mockResolvedValueOnce(2).mockResolvedValueOnce(1);
    const tx = { $executeRaw } as unknown as TransactionClient;

    await expect(repo.deleteConversationCascade('c1', tx)).resolves.toBe(true);
    expect($executeRaw).toHaveBeenCalledTimes(2);
  });
});
