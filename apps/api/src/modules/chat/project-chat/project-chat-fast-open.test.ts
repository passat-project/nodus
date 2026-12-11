import { describe, expect, it, vi } from 'vitest';

import { ProjectChatRepository } from './project-chat.repository.js';
import { ProjectChatService } from './project-chat.service.js';

describe('ProjectChat быстрый read-only путь openForUser/openChatForUser (#1431)', () => {
  it('ProjectChatRepository.findSyncedForUser находит обе беседы и возвращает null при неполной паре', async () => {
    const noPrisma = new ProjectChatRepository();
    expect(await noPrisma.findSyncedForUser('p1', 'u1')).toBeNull();

    const queryRaw = vi
      .fn()
      .mockResolvedValueOnce([
        { id: 'ch-1', type: 'project_channel' },
        { id: 'chat-1', type: 'project_chat' },
      ])
      .mockResolvedValueOnce([{ id: 'ch-1', type: 'project_channel' }]);
    const repo = new ProjectChatRepository({ $queryRaw: queryRaw } as never);

    expect(await repo.findSyncedForUser('p1', 'u1')).toEqual({
      channelId: 'ch-1',
      chatId: 'chat-1',
    });
    expect(await repo.findSyncedForUser('p1', 'u1')).toBeNull();
  });

  it('ProjectChatService.openForUser / openChatForUser не вызывают syncAll, когда беседы уже синхронизированы', async () => {
    const repo = {
      findSyncedForUser: vi.fn(async () => ({ channelId: 'ch-1', chatId: 'chat-1' })),
    };
    const txRunner = { run: vi.fn() };
    const projects = {
      canView: vi.fn(async () => true),
      roster: vi.fn(async () => ({ managerId: 'u1', memberIds: ['u1'] })),
    };
    const service = new ProjectChatService(
      repo as never,
      txRunner as never,
      {} as never,
      projects as never,
    );

    expect(await service.openForUser('p1', { id: 'u1', permissions: [] })).toBe('ch-1');
    expect(await service.openChatForUser('p1', { id: 'u1', permissions: [] })).toBe('chat-1');
    expect(txRunner.run).not.toHaveBeenCalled();
  });
});
