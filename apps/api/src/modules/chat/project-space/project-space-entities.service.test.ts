import { describe, expect, it, vi } from 'vitest';
import {
  EMPTY_UNREAD_BUCKETS,
  NO_PROJECT_SPACE_ID,
  type ConversationListItem,
} from '@nodus/contracts';

import { encodeCursor } from '../../../core/pagination/cursor.util.js';
import { ProjectSpaceEntitiesService } from './project-space-entities.service.js';

const USER_ID = '00000000-0000-4000-8000-000000000001';
const PROJ_A = '00000000-0000-4000-8000-000000000011';
const PROJ_SECRET = '00000000-0000-4000-8000-000000000099';

describe('ProjectSpaceEntitiesService — «Без проекта» и маскировка секретных проектов (#1510)', () => {
  it('скрывает project у задач из секретного проекта в списке «Без проекта»', async () => {
    const entitiesRepo = {
      listEntityConversations: vi
        .fn()
        .mockResolvedValue([{ id: 'conv-secret-task', project_id: PROJ_SECRET }]),
    };
    const itemMapper = {
      toItems: vi.fn().mockResolvedValue([
        {
          id: 'conv-secret-task',
          type: 'task',
          project: { id: PROJ_SECRET, name: 'Секретный', code: 'SEC', color: 'pink' },
          unread: { ...EMPTY_UNREAD_BUCKETS },
        } as unknown as ConversationListItem,
      ]),
    };
    const projectReader = {
      refsFor: vi.fn().mockResolvedValue([]),
    };
    const service = new ProjectSpaceEntitiesService(
      entitiesRepo as never,
      {} as never,
      { listMembers: vi.fn().mockResolvedValue([]) } as never,
      itemMapper as never,
      { userProjectStates: vi.fn().mockResolvedValue([]) } as never,
      { findRefs: vi.fn().mockResolvedValue([]) } as never,
      projectReader as never,
    );

    const res = await service.listConversations(
      { id: USER_ID, permissions: [] },
      NO_PROJECT_SPACE_ID,
      { kind: 'task', limit: 20, includeClosed: false, unreadOnly: false },
    );
    expect(res.items[0]?.project).toBeNull();
  });

  it('spaceSummary возвращает сводку для «Без проекта» и реального проекта с membersCount', async () => {
    const entitiesRepo = {
      spaceSummary: vi.fn().mockResolvedValue({
        tasksUnread: { urgent: 0, important: 1, normal: 0, quiet: 0 },
        lettersUnread: { ...EMPTY_UNREAD_BUCKETS },
        hasLetters: false,
        pinned: true,
        muted: false,
      }),
    };
    const projects = {
      userProjectStates: vi.fn().mockResolvedValue([{ id: PROJ_A }]),
      canView: vi.fn().mockResolvedValue(true),
      roster: vi.fn().mockResolvedValue({ managerId: USER_ID, memberIds: [USER_ID, 'u-2', 'u-3'] }),
    };
    const service = new ProjectSpaceEntitiesService(
      entitiesRepo as never,
      {} as never,
      {} as never,
      {} as never,
      projects as never,
      {} as never,
    );

    const virt = await service.spaceSummary({ id: USER_ID, permissions: [] }, NO_PROJECT_SPACE_ID);
    expect(virt).toMatchObject({ membersCount: 0, pinned: false, muted: false });

    const real = await service.spaceSummary({ id: USER_ID, permissions: [] }, PROJ_A);
    expect(real).toMatchObject({ membersCount: 3, pinned: true, muted: false });
  });

  it('listConversations в реальном проекте ищет через taskChat/letterChat и проверяет членство', async () => {
    const entitiesRepo = {
      listEntityConversations: vi.fn().mockResolvedValue([]),
    };
    const projects = {
      canView: vi.fn().mockResolvedValue(true),
      roster: vi.fn().mockResolvedValue({ managerId: USER_ID, memberIds: [] }),
    };
    const taskChat = { searchIds: vi.fn().mockResolvedValue(['t-1']) };
    const letterChat = { searchIds: vi.fn().mockResolvedValue(['l-1']) };
    const service = new ProjectSpaceEntitiesService(
      entitiesRepo as never,
      {} as never,
      {} as never,
      {} as never,
      projects as never,
      {} as never,
      undefined,
      taskChat as never,
      letterChat as never,
    );

    const r1 = await service.listConversations({ id: USER_ID, permissions: [] }, PROJ_A, {
      kind: 'task',
      search: 'кровля',
      limit: 20,
      includeClosed: false,
      unreadOnly: false,
    });
    expect(r1).toEqual({ items: [], nextCursor: null });
    expect(taskChat.searchIds).toHaveBeenCalledWith('кровля', 200);

    await service.listConversations({ id: USER_ID, permissions: [] }, PROJ_A, {
      kind: 'letter',
      search: 'исх',
      limit: 20,
      includeClosed: true,
      unreadOnly: true,
    });
    expect(letterChat.searchIds).toHaveBeenCalledWith('исх', 200);
  });

  it('noProjectFeed строит ASC-ленту и добавляет projectLabel только для видимых проектов', async () => {
    const c1 = {
      id: '00000000-0000-4000-8000-000000000301',
      kind: 'task' as const,
      conversationId: '00000000-0000-4000-8000-000000000301',
      projectId: PROJ_A,
      rootMessageId: null,
      rootSeq: null,
      taskId: 't-1',
      letterId: null,
      nodeId: null,
      entityClosed: false,
      at: new Date('2026-12-14T12:00:00Z'),
      totalRepliesCount: 2,
      isMember: true,
      following: true,
      unread: { ...EMPTY_UNREAD_BUCKETS },
    };
    const c2 = {
      ...c1,
      id: '00000000-0000-4000-8000-000000000302',
      kind: 'letter' as const,
      conversationId: '00000000-0000-4000-8000-000000000302',
      projectId: PROJ_SECRET,
      taskId: null,
      letterId: 'l-1',
      at: new Date('2026-12-14T11:00:00Z'),
    };
    const entitiesRepo = {
      listNoProjectFeedCandidates: vi.fn().mockResolvedValue([c1, c2]),
    };
    const feedRepo = {
      loadPreviewsAndAuthors: vi.fn().mockResolvedValue({
        previewsByCard: new Map([
          [
            c1.id,
            [
              {
                id: 'm1',
                seq: 1,
                authorId: USER_ID,
                text: 'Привет',
                createdAt: c1.at,
                hasAttachments: false,
                attachmentKind: null,
                urgent: false,
                isPoll: false,
              },
            ],
          ],
        ]),
        authorsByCard: new Map([[c1.id, [USER_ID]]]),
      }),
    };
    const service = new ProjectSpaceEntitiesService(
      entitiesRepo as never,
      feedRepo as never,
      {} as never,
      {} as never,
      { userProjectStates: vi.fn().mockResolvedValue([]) } as never,
      {
        findRefs: vi
          .fn()
          .mockResolvedValue([{ id: USER_ID, displayName: 'Иван Петров', avatarUrl: null }]),
      } as never,
      {
        refsFor: vi
          .fn()
          .mockResolvedValue([
            { id: PROJ_A, name: 'Открытый проект', code: 'ОП-1', color: 'blue' },
          ]),
      } as never,
      {
        taskFeedMeta: vi
          .fn()
          .mockResolvedValue([{ id: 't-1', number: 5, title: 'Задача 5', stageName: 'В работе' }]),
      } as never,
      {
        letterFeedMeta: vi
          .fn()
          .mockResolvedValue([
            { id: 'l-1', regNumber: 'ВХ-1', subject: 'Письмо', stageName: 'Новое' },
          ]),
      } as never,
    );

    const feed = await service.noProjectFeed({ id: USER_ID, permissions: [] }, { limit: 1 });
    expect(feed.items).toHaveLength(1);
    expect(feed.items[0]?.projectLabel).toBe('ОП-1 · Открытый проект');
    expect(feed.nextCursor).toBeTruthy();
  });

  it('listConversations (#1807): успешный поиск — 1 вызов; 0 результатов → fallback и probe на 2-й странице', async () => {
    const entitiesRepo = { listEntityConversations: vi.fn() };
    const projects = {
      canView: vi.fn().mockResolvedValue(true),
      roster: vi.fn().mockResolvedValue({ managerId: USER_ID, memberIds: [] }),
    };
    const taskChat = { searchIds: vi.fn() };
    const itemMapper = {
      toItems: vi.fn().mockResolvedValue([{ id: 'conv-1', type: 'task', project: null }]),
    };
    const service = new ProjectSpaceEntitiesService(
      entitiesRepo as never,
      {} as never,
      { listMembers: vi.fn().mockResolvedValue([]) } as never,
      itemMapper as never,
      projects as never,
      { findRefs: vi.fn().mockResolvedValue([]) } as never,
      undefined,
      taskChat as never,
    );

    // Обычный успешный поиск — ровно 1 вызов.
    taskChat.searchIds.mockResolvedValueOnce(['t-1']);
    entitiesRepo.listEntityConversations.mockResolvedValueOnce([{ id: 'conv-1' }]);
    const direct = await service.listConversations({ id: USER_ID, permissions: [] }, PROJ_A, {
      kind: 'task',
      search: 'кровля',
      limit: 20,
      includeClosed: false,
      unreadOnly: false,
    });
    expect(direct.items).toHaveLength(1);
    expect(taskChat.searchIds).toHaveBeenCalledTimes(1);

    // Пустая 1-я выдача → fallback раскладки ('rhjdkz' → 'кровля').
    vi.clearAllMocks();
    projects.canView.mockResolvedValue(true);
    projects.roster.mockResolvedValue({ managerId: USER_ID, memberIds: [] });
    taskChat.searchIds.mockResolvedValueOnce([]).mockResolvedValueOnce(['t-1']);
    entitiesRepo.listEntityConversations
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'conv-1' }]);
    const fallback = await service.listConversations({ id: USER_ID, permissions: [] }, PROJ_A, {
      kind: 'task',
      search: 'rhjdkz',
      limit: 20,
      includeClosed: false,
      unreadOnly: false,
    });
    expect(fallback.items).toHaveLength(1);
    expect(taskChat.searchIds).toHaveBeenNthCalledWith(1, 'rhjdkz', 200);
    expect(taskChat.searchIds).toHaveBeenNthCalledWith(2, 'кровля', 200);

    // 2-я страница с курсором: probe проверяет offset=0, limit=1 и блокирует fallback, если исходные записи есть.
    vi.clearAllMocks();
    projects.canView.mockResolvedValue(true);
    projects.roster.mockResolvedValue({ managerId: USER_ID, memberIds: [] });
    taskChat.searchIds.mockResolvedValue(['t-1']);
    entitiesRepo.listEntityConversations
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'conv-1' }]);
    const page2 = await service.listConversations({ id: USER_ID, permissions: [] }, PROJ_A, {
      kind: 'task',
      search: 'rhjdkz',
      cursor: encodeCursor({ offset: 20 }),
      limit: 20,
      includeClosed: false,
      unreadOnly: false,
    });
    expect(page2.items).toEqual([]);
    expect(entitiesRepo.listEntityConversations).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ offset: 0, limit: 1 }),
    );
  });
});
