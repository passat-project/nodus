import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import {
  checkProjectFeedAccess,
  executeJoinFromFeed,
  loadReadableConversationRow,
} from './project-feed-access.helper.js';

/** Модульные тесты `checkProjectFeedAccess` (#1711): закрытие приватных задач и незарегистрированных писем. */
describe('checkProjectFeedAccess (#1711)', () => {
  const ACTOR = { id: 'u-1', permissions: [] as string[] };

  function makeDeps(opts: {
    convType: 'task' | 'letter';
    taskPublic?: boolean;
    letterPublic?: boolean;
    letterRegistered?: boolean;
  }) {
    return {
      conversations: {
        findTypeAndPermissions: vi.fn(async () => ({
          type: opts.convType,
          projectId: 'p-1',
          taskId: opts.convType === 'task' ? 't-1' : null,
          letterId: opts.convType === 'letter' ? 'l-1' : null,
          permissions: null,
        })),
      },
      projects: {
        canView: vi.fn(async () => true),
        roster: vi.fn(async () => ({ managerId: 'u-mgr', memberIds: ['u-1'] })),
      },
      taskChat: {
        confidentialTaskIds: vi.fn(async () => new Set<string>()),
        canView: vi.fn(async () => true),
        projectIdAndClosed: vi.fn(async () => ({ projectId: 'p-1', closed: false })),
        isPublicToProject: vi.fn(async () => opts.taskPublic ?? true),
      },
      letterChat: {
        textDeniedLetterIds: vi.fn(async () => new Set<string>()),
        canView: vi.fn(async () => true),
        projectIdAndClosed: vi.fn(async () => ({ projectId: 'p-1', closed: false })),
        letterFeedMeta: vi.fn(async () => [
          {
            id: 'l-1',
            registered: opts.letterRegistered ?? true,
            confidential: false,
          },
        ]),
        isPublicToProject: vi.fn(async () => opts.letterPublic ?? true),
      },
    };
  }

  it('запрещает read-only доступ к приватной/restricted задаче даже для участника проекта', async () => {
    const deps = makeDeps({ convType: 'task', taskPublic: false });
    expect(await checkProjectFeedAccess(deps as never, 'c-task', ACTOR)).toEqual({
      allowed: false,
      canJoin: false,
    });
  });

  it('запрещает read-only доступ к незарегистрированному или непубличному письму', async () => {
    const unreg = makeDeps({ convType: 'letter', letterRegistered: false, letterPublic: true });
    expect(await checkProjectFeedAccess(unreg as never, 'c-letter', ACTOR)).toEqual({
      allowed: false,
      canJoin: false,
    });

    const nonPublic = makeDeps({ convType: 'letter', letterRegistered: true, letterPublic: false });
    expect(await checkProjectFeedAccess(nonPublic as never, 'c-letter', ACTOR)).toEqual({
      allowed: false,
      canJoin: false,
    });
  });

  it('разрешает read-only доступ к публичной задаче и зарегистрированному публичному письму', async () => {
    const okTask = makeDeps({ convType: 'task', taskPublic: true });
    expect(await checkProjectFeedAccess(okTask as never, 'c-task', ACTOR)).toMatchObject({
      allowed: true,
      canJoin: true,
      entityType: 'task',
      entityId: 't-1',
    });

    const okLetter = makeDeps({ convType: 'letter', letterRegistered: true, letterPublic: true });
    expect(await checkProjectFeedAccess(okLetter as never, 'c-letter', ACTOR)).toMatchObject({
      allowed: true,
      canJoin: true,
      entityType: 'letter',
      entityId: 'l-1',
    });
  });

  it('тихий просмотр чата задачи вне ростера проекта (#1961): loadReadableConversationRow и executeJoinFromFeed', async () => {
    const readerRow = { id: 'c-task', type: 'task', task_id: 't-1' };
    const conversations = {
      findListItem: vi.fn(async () => null),
      findListItemAsReader: vi.fn(async () => readerRow),
      findTaskId: vi.fn(async () => 't-1'),
      findTypeAndPermissions: vi.fn(async () => ({
        type: 'task',
        projectId: null,
        taskId: 't-1',
        letterId: null,
        permissions: null,
      })),
    };
    const joinAsObserver = vi.fn(async () => 'joined' as const);
    const taskChat = {
      isDecider: vi.fn(async () => false),
      canView: vi.fn(async () => true),
      confidentialTaskIds: vi.fn(async () => new Set<string>()),
      projectIdAndClosed: vi.fn(async () => ({ projectId: null, closed: false })),
      joinAsObserver,
    };
    const taskChatService = { sync: vi.fn(async () => 'c-task') };

    const loaded = await loadReadableConversationRow(
      { conversations, taskChat } as never,
      'c-task',
      ACTOR,
    );
    expect(loaded.row).toMatchObject({ id: 'c-task', canJoin: true });

    await executeJoinFromFeed(
      { conversations, taskChat, taskChatService } as never,
      ACTOR,
      'c-task',
    );
    expect(joinAsObserver).toHaveBeenCalledWith('t-1', ACTOR, undefined);
    expect(taskChatService.sync).toHaveBeenCalledWith('t-1', ACTOR.id, { unmuteUserId: ACTOR.id });

    // Закрытая задача: читать можно, но canJoin = false (POST /join → 403).
    taskChat.projectIdAndClosed.mockResolvedValueOnce({ projectId: null, closed: true });
    const loadedClosed = await loadReadableConversationRow(
      { conversations, taskChat } as never,
      'c-task',
      ACTOR,
    );
    expect(loadedClosed.row).toMatchObject({ id: 'c-task', canJoin: false });

    taskChat.projectIdAndClosed.mockResolvedValueOnce({ projectId: null, closed: true });
    await expect(
      executeJoinFromFeed({ conversations, taskChat, taskChatService } as never, ACTOR, 'c-task'),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    // Конфиденциальная задача / секретный проект (denied в confidentialTaskIds): 404 без утечки метаданных.
    taskChat.confidentialTaskIds.mockResolvedValueOnce(new Set(['t-1']));
    await expect(
      loadReadableConversationRow({ conversations, taskChat } as never, 'c-task', ACTOR),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });
});
