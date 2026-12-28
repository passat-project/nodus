import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { executeLookupMessages } from '../messages/messages-read-conversation.helper.js';
import { MessagePinsService } from '../messages/message-pins.service.js';
import { PollsService } from '../polls/polls.service.js';
import { ConversationMembersService } from './conversation-members.service.js';
import { resolveConversationReadAccess } from './conversation-read-access.helper.js';

const CONV_ID = '11111111-1111-4111-8111-111111111111';
const TASK_ID = '22222222-2222-4222-8222-222222222222';
const PROJECT_ID = '33333333-3333-4333-8333-333333333333';
const READER = { id: 'u-project-member', permissions: [] as string[] };
const STRANGER = { id: 'u-stranger', permissions: [] as string[] };
const DECIDER = { id: 'u-decider', permissions: [] as string[] };

/**
 * Unit-тесты единого read-доступа к беседам задач (#1916, W1-09-1):
 * участник открытого проекта (read-only) и решающий шага получают 200 на
 * `messages/lookup`, `pins`, `members`, `poll/voters`; посторонний и
 * конфиденциальная задача по-прежнему получают 404.
 */
describe('Read-only доступ к вспомогательным эндпоинтам беседы задачи (#1916, W1-09-1)', () => {
  function makeReadDeps(opts?: { confidential?: boolean }) {
    const conversations = {
      findMembership: vi.fn(async () => null),
      findTaskId: vi.fn(async () => TASK_ID),
      findTypeAndPermissions: vi.fn(async () => ({
        type: 'task',
        projectId: PROJECT_ID,
        taskId: TASK_ID,
        letterId: null,
        permissions: null,
      })),
      listMembers: vi.fn(async () => [{ userId: 'u-assignee', role: 'owner' }]),
      listMembersPage: vi.fn(async () => [
        { userId: 'u-assignee', role: 'owner', joinedAt: new Date('2026-12-20T10:00:00Z') },
      ]),
    };
    const taskChat = {
      isDecider: vi.fn(async (_tid: string, uid: string) => uid === DECIDER.id),
      confidentialTaskIds: vi.fn(async () =>
        opts?.confidential ? new Set([TASK_ID]) : new Set<string>(),
      ),
      isPublicToProject: vi.fn(async () => !opts?.confidential),
      canView: vi.fn(async (_tid: string, actor: { id: string }) => actor.id !== STRANGER.id),
      projectIdAndClosed: vi.fn(async () => ({ projectId: PROJECT_ID, closed: false })),
    };
    const projectChat = {
      canView: vi.fn(async (_pid: string, actor: { id: string }) => actor.id === READER.id),
      roster: vi.fn(async () => ({
        managerId: 'u-mgr',
        memberIds: [READER.id],
      })),
    };
    return { conversations, taskChat, projectChat };
  }

  it('resolveConversationReadAccess: пропускает участника проекта и решающего, отклоняет постороннего и конфиденциальную задачу (404)', async () => {
    const deps = makeReadDeps();
    await expect(resolveConversationReadAccess(deps as never, READER, CONV_ID)).resolves.toEqual({
      isMember: false,
      membership: null,
    });
    await expect(resolveConversationReadAccess(deps as never, DECIDER, CONV_ID)).resolves.toEqual({
      isMember: false,
      membership: null,
    });
    await expect(
      resolveConversationReadAccess(deps as never, STRANGER, CONV_ID),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });

    const confDeps = makeReadDeps({ confidential: true });
    await expect(
      resolveConversationReadAccess(confDeps as never, READER, CONV_ID),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('executeLookupMessages: работает для участника проекта и решающего, 404 для постороннего', async () => {
    const { conversations, taskChat, projectChat } = makeReadDeps();
    const tx = {} as TransactionClient;
    const repo = {
      findLiveByIdsInConversation: vi.fn(async () => [{ id: 'm-1', text: 'Итог' }]),
    };
    const txRunner = { run: vi.fn(async <T>(fn: (c: TransactionClient) => Promise<T>) => fn(tx)) };
    const deps = { repo, conversations, txRunner, taskChat, projectChat } as never;

    const byReader = await executeLookupMessages(deps, READER, CONV_ID, ['m-1']);
    expect(byReader.messages).toHaveLength(1);

    const byDecider = await executeLookupMessages(deps, DECIDER, CONV_ID, ['m-1']);
    expect(byDecider.messages).toHaveLength(1);

    await expect(executeLookupMessages(deps, STRANGER, CONV_ID, ['m-1'])).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });

  it('MessagePinsService.listPins: работает для участника проекта и решающего, 404 для постороннего', async () => {
    const { conversations, taskChat, projectChat } = makeReadDeps();
    const pins = { listWithMessages: vi.fn(async () => []) };
    const service = new MessagePinsService(
      {} as never,
      pins as never,
      conversations as never,
      { toDtos: vi.fn(async () => []) } as never,
      {} as never,
      {} as never,
      { findRefs: vi.fn(async () => []) } as never,
      undefined,
      taskChat as never,
      undefined,
      projectChat as never,
    );

    await expect(service.listPins(READER, CONV_ID)).resolves.toEqual([]);
    await expect(service.listPins(DECIDER, CONV_ID)).resolves.toEqual([]);
    await expect(service.listPins(STRANGER, CONV_ID)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });

  it('ConversationMembersService.list: работает для участника проекта и решающего, 404 для постороннего, 403 на deactivatedOnly', async () => {
    const { conversations, taskChat, projectChat } = makeReadDeps();
    const userProfiles = {
      listDeactivatedIds: vi.fn(async () => []),
      findRefs: vi.fn(async () => [{ id: 'u-assignee', displayName: 'Иван', avatarUrl: null }]),
    };
    const service = new ConversationMembersService(
      conversations as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      userProfiles as never,
      undefined,
      taskChat as never,
      undefined,
      projectChat as never,
    );

    const page = await service.list(READER, CONV_ID, { limit: 20 });
    expect(page.items).toHaveLength(1);

    const deciderPage = await service.list(DECIDER, CONV_ID, { limit: 20 });
    expect(deciderPage.items).toHaveLength(1);

    await expect(
      service.list(READER, CONV_ID, { limit: 20, deactivatedOnly: true }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    await expect(service.list(STRANGER, CONV_ID, { limit: 20 })).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });

  it('PollsService.voters: работает для участника проекта и решающего на закрытом опросе, 404 для постороннего', async () => {
    const { conversations, taskChat, projectChat } = makeReadDeps();
    const polls = {
      snapshotForMessage: vi.fn(async () => ({
        row: {
          id: 'poll-1',
          authorId: 'u-assignee',
          conversationType: 'task',
          question: 'Согласны?',
          multiple: false,
          anonymous: false,
          revote: true,
          allowAddOptions: false,
          closesAt: null,
          closedAt: new Date('2026-12-20T12:00:00Z'),
        },
        options: [{ id: 'opt-1', text: 'Да', sortOrder: 0, createdById: 'u-assignee' }],
        votes: [
          { userId: 'u-assignee', optionId: 'opt-1', createdAt: new Date('2026-12-20T11:00:00Z') },
        ],
      })),
    };
    const messages = {
      findByIdInConversation: vi.fn(async () => ({ id: 'm-poll', deletedAt: null })),
    };
    const userProfiles = {
      filterActiveUserIds: vi.fn(async (ids: string[]) => ids),
      findRefs: vi.fn(async () => [{ id: 'u-assignee', displayName: 'Иван', avatarUrl: null }]),
    };
    const service = new PollsService(
      polls as never,
      messages as never,
      conversations as never,
      {} as never,
      {} as never,
      {} as never,
      userProfiles as never,
      taskChat as never,
      projectChat as never,
    );

    const res = await service.voters(READER, CONV_ID, 'm-poll');
    expect(res.total).toBe(1);

    const deciderRes = await service.voters(DECIDER, CONV_ID, 'm-poll');
    expect(deciderRes.total).toBe(1);

    await expect(service.voters(STRANGER, CONV_ID, 'm-poll')).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
  });
});
