import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { encodeCursor } from '../../../core/pagination/cursor.util.js';
import { AiPrivacyContext } from '../../../core/privacy/ai-privacy-context.js';
import { ChannelThreadsService } from './channel-threads.service.js';
import type { ChannelThreadRow } from './channel-threads.repository.js';

const CONV = '00000000-0000-4000-8000-000000000001';
const ME = '00000000-0000-4000-8000-000000000010';
const AUTHOR = '00000000-0000-4000-8000-000000000020';
const ROOT_1 = '00000000-0000-4000-8000-000000000101';
const ROOT_2 = '00000000-0000-4000-8000-000000000102';
const REPLY_1 = '00000000-0000-4000-8000-000000000201';
const REPLY_2 = '00000000-0000-4000-8000-000000000202';

function makeRow(over: Partial<ChannelThreadRow> = {}): ChannelThreadRow {
  return {
    thread_root_id: ROOT_1,
    root_seq: 10n,
    root_author_id: AUTHOR,
    root_text: 'График отпусков на лето',
    root_text_format: 'markdown',
    root_deleted_at: null,
    root_attachment_kind: null,
    root_created_at: new Date('2026-12-10T09:00:00.000Z'),
    replies_count: 6,
    unread_count: 2,
    watching: true,
    last_reply_id: REPLY_1,
    last_reply_seq: 42n,
    last_reply_author_id: ME,
    last_reply_text: 'Ок, перенесу на июль',
    last_reply_text_format: 'markdown',
    last_reply_attachment_kind: null,
    last_reply_created_at: new Date('2026-12-28T11:00:00.000Z'),
    ...over,
  };
}

describe('ChannelThreadsService (#1955)', () => {
  function setup(opts: { projectReader?: { knowledgeStates: ReturnType<typeof vi.fn> } } = {}) {
    const repo = { listThreads: vi.fn<(...args: unknown[]) => Promise<ChannelThreadRow[]>>() };
    const conversations = {
      findMembership: vi.fn(),
      findTaskId: vi.fn().mockResolvedValue(null),
      findLetterId: vi.fn().mockResolvedValue(null),
      findTypeAndPermissions: vi.fn().mockResolvedValue(null),
    };
    const userProfiles = {
      findRefs: vi.fn().mockResolvedValue([
        { id: ME, displayName: 'Алексей Климович', avatarUrl: null },
        { id: AUTHOR, displayName: 'Иван Петров', avatarUrl: null },
      ]),
    };
    const service = new ChannelThreadsService(
      repo as never,
      conversations as never,
      userProfiles as never,
      undefined,
      opts.projectReader as never,
    );
    return { service, repo, conversations, userProfiles };
  }

  it('отказывает 404 не-участнику беседы', async () => {
    const { service, conversations, repo } = setup();
    conversations.findMembership.mockResolvedValue(null);

    await expect(service.list(ME, CONV, { scope: 'mine', limit: 20 })).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    expect(repo.listThreads).not.toHaveBeenCalled();
  });

  it('возвращает страницу обсуждений с авторами и keyset-курсором по last_reply_seq', async () => {
    const { service, conversations, repo, userProfiles } = setup();
    conversations.findMembership.mockResolvedValue({ conversationId: CONV, userId: ME });
    repo.listThreads.mockResolvedValue([
      makeRow(),
      makeRow({
        thread_root_id: ROOT_2,
        root_seq: 5n,
        root_deleted_at: new Date('2026-12-12T10:00:00.000Z'),
        root_text: '',
        last_reply_id: REPLY_2,
        last_reply_seq: 30n,
        last_reply_attachment_kind: 'image',
      }),
    ]);

    const page = await service.list(ME, CONV, { scope: 'mine', limit: 1 });

    expect(repo.listThreads).toHaveBeenCalledWith({
      conversationId: CONV,
      userId: ME,
      isMember: true,
      scope: 'mine',
      cursorSeq: undefined,
      limit: 1,
    });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).toMatchObject({
      threadRootId: ROOT_1,
      rootSeq: 10,
      rootText: 'График отпусков на лето',
      rootDeleted: false,
      repliesCount: 6,
      unreadCount: 2,
      watching: true,
      lastReply: {
        id: REPLY_1,
        seq: 42,
        author: { id: ME, displayName: 'Алексей Климович' },
        text: 'Ок, перенесу на июль',
      },
      lastActivityAt: '2026-12-28T11:00:00.000Z',
    });
    expect(page.nextCursor).toBeTruthy();
    expect(userProfiles.findRefs).toHaveBeenCalledWith([AUTHOR, ME]);

    // Второй вызов с полученным курсором передаёт cursorSeq = 42n в репозиторий.
    repo.listThreads.mockResolvedValue([]);
    const next = await service.list(ME, CONV, {
      scope: 'mine',
      limit: 1,
      cursor: page.nextCursor!,
    });
    expect(repo.listThreads).toHaveBeenLastCalledWith(expect.objectContaining({ cursorSeq: 42n }));
    expect(next).toEqual({ items: [], nextCursor: null });
  });

  it('скрывает 404 конфиденциальный канал проекта в облачном ИИ-контуре (AiPrivacyContext)', async () => {
    const projectId = '00000000-0000-4000-8000-000000000999';
    const projectReader = {
      knowledgeStates: vi.fn().mockResolvedValue(new Map([[projectId, { visibility: 'secret' }]])),
    };
    const { service, conversations, repo } = setup({ projectReader });
    conversations.findMembership.mockResolvedValue({ conversationId: CONV, userId: ME });
    conversations.findTypeAndPermissions.mockResolvedValue({
      type: 'project_channel',
      projectId,
      permissions: {},
    });

    await expect(
      AiPrivacyContext.run(true, () => service.list(ME, CONV, { scope: 'mine', limit: 20 })),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    expect(repo.listThreads).not.toHaveBeenCalled();
  });

  it('отклоняет курсор с seq вне диапазона PostgreSQL int8 (1..INT8_MAX)', async () => {
    const { service, conversations, repo } = setup();
    conversations.findMembership.mockResolvedValue({ conversationId: CONV, userId: ME });
    const overflowCursor = encodeCursor({ seq: '9223372036854775808' });

    await expect(
      service.list(ME, CONV, { scope: 'mine', limit: 20, cursor: overflowCursor }),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    expect(repo.listThreads).not.toHaveBeenCalled();
  });
});
