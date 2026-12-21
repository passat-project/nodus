import { PROJECT_EVENTS, TASK_EVENTS, type DomainEvent } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { LetterChatConfidentialFileAccess } from './access/letter-chat-confidential-file-access.js';
import { TaskChatConfidentialFileAccess } from './access/task-chat-confidential-file-access.js';
import { resolveChatConversationMeta } from './chat-episode-reader.helpers.js';
import { MembershipReaderProvider } from './membership-reader.provider.js';
import { ProjectChatHandlers } from './project-chat/project-chat.handlers.js';
import { TaskUpdatedChatHandler } from './task-chat/task-chat.handlers.js';
import { TaskChatService } from './task-chat/task-chat.service.js';

const USER_ID = '11111111-1111-4111-8111-111111111111';
const PROJECT_ID = '22222222-2222-4222-8222-222222222222';
const HIDDEN_PROJECT_ID = '33333333-3333-4333-8333-333333333333';
const FILE_1 = '44444444-4444-4444-8444-444444444444';
const FILE_2 = '55555555-5555-4555-8555-555555555555';
const TASK_1 = '66666666-6666-4666-8666-666666666666';
const TASK_2 = '77777777-7777-4777-8777-777777777777';
const LETTER_1 = '88888888-8888-4888-8888-888888888888';

describe('Chat membership and privacy Wave 4B (#1709)', () => {
  describe('MembershipReaderProvider.readableConversationIds', () => {
    const makeMembershipProvider = (opts?: {
      memberConvIds?: string[];
      deciderTaskIds?: string[];
      deciderConvIds?: string[];
      flagsByModule?: Record<string, boolean>;
    }) => {
      const prisma = {
        conversationMember: {
          findMany: vi.fn(async () =>
            (opts?.memberConvIds ?? ['conv-1']).map((conversationId) => ({ conversationId })),
          ),
        },
        conversation: {
          findMany: vi.fn(async () => (opts?.deciderConvIds ?? []).map((id) => ({ id }))),
        },
      };
      const taskChat = { deciderTaskIds: vi.fn(async () => opts?.deciderTaskIds ?? []) };
      const flags = { isEnabled: vi.fn(async (k: string) => opts?.flagsByModule?.[k] ?? true) };
      const provider = new MembershipReaderProvider(
        prisma as never,
        taskChat as never,
        flags as never,
      );
      return { provider, prisma, taskChat, flags };
    };

    it('фильтрует hiddenProjectIds в conversationMember и в decider task chats', async () => {
      const { provider, prisma, taskChat } = makeMembershipProvider({
        memberConvIds: ['conv-open'],
        deciderTaskIds: [TASK_1],
        deciderConvIds: ['conv-decider'],
      });
      const ids = await provider.readableConversationIds(USER_ID, {
        hiddenProjectIds: [HIDDEN_PROJECT_ID, HIDDEN_PROJECT_ID],
      });
      expect(ids).toEqual(['conv-open', 'conv-decider']);
      expect(prisma.conversationMember.findMany).toHaveBeenCalledWith({
        where: {
          userId: USER_ID,
          conversation: {
            OR: [
              { type: { notIn: ['task', 'project_channel', 'project_chat', 'project_node'] } },
              { projectId: null },
              { projectId: { notIn: [HIDDEN_PROJECT_ID] } },
            ],
          },
        },
        select: { conversationId: true },
      });
      expect(taskChat.deciderTaskIds).toHaveBeenCalledWith(USER_ID);
      expect(prisma.conversation.findMany).toHaveBeenCalledWith({
        where: {
          taskId: { in: [TASK_1] },
          OR: [{ projectId: null }, { projectId: { notIn: [HIDDEN_PROJECT_ID] } }],
        },
        select: { id: true },
      });
    });

    it('учитывает enabledDomains: false и читает FeatureFlagService при отсутствии опции', async () => {
      const explicit = makeMembershipProvider({
        memberConvIds: ['conv-direct'],
        deciderTaskIds: [TASK_1],
      });
      expect(
        await explicit.provider.readableConversationIds(USER_ID, {
          enabledDomains: { tasks: false, correspondence: false, projects: false },
        }),
      ).toEqual(['conv-direct']);
      expect(explicit.flags.isEnabled).not.toHaveBeenCalled();
      expect(explicit.taskChat.deciderTaskIds).not.toHaveBeenCalled();
      expect(explicit.prisma.conversationMember.findMany).toHaveBeenCalledWith({
        where: {
          userId: USER_ID,
          conversation: {
            type: { notIn: ['task', 'letter', 'project_channel', 'project_chat', 'project_node'] },
          },
        },
        select: { conversationId: true },
      });

      const byFlags = makeMembershipProvider({
        memberConvIds: ['conv-group'],
        flagsByModule: { tasks: false, correspondence: true, projects: false },
      });
      expect(await byFlags.provider.readableConversationIds(USER_ID)).toEqual(['conv-group']);
      expect(byFlags.flags.isEnabled).toHaveBeenCalledWith('tasks');
      expect(byFlags.flags.isEnabled).toHaveBeenCalledWith('correspondence');
      expect(byFlags.flags.isEnabled).toHaveBeenCalledWith('projects');
      expect(byFlags.taskChat.deciderTaskIds).not.toHaveBeenCalled();
    });
  });

  describe('LetterChatConfidentialFileAccess и TaskChatConfidentialFileAccess textDeniedFileIds', () => {
    it('LetterChatConfidentialFileAccess: батч letterIdsByFileIds и фолбэк', async () => {
      const batchRepo = {
        letterIdsByFileIds: vi.fn(
          async () =>
            new Map([
              [FILE_1, [LETTER_1]],
              [FILE_2, ['letter-open']],
            ]),
        ),
        letterIdsByFileId: vi.fn(),
      };
      const letters = { textDeniedLetterIds: vi.fn(async () => new Set([LETTER_1])) };
      const batchAccess = new LetterChatConfidentialFileAccess(
        batchRepo as never,
        letters as never,
      );

      expect(await batchAccess.textDeniedFileIds([])).toEqual(new Set());
      expect(await batchAccess.textDeniedFileIds([FILE_1, FILE_2, FILE_1])).toEqual(
        new Set([FILE_1]),
      );
      expect(batchRepo.letterIdsByFileIds).toHaveBeenCalledWith([FILE_1, FILE_2], undefined);
      expect(batchRepo.letterIdsByFileId).not.toHaveBeenCalled();

      const fallbackRepo = {
        letterIdsByFileId: vi.fn(async (id: string) => (id === FILE_1 ? [LETTER_1] : [])),
      };
      const fallbackAccess = new LetterChatConfidentialFileAccess(
        fallbackRepo as never,
        letters as never,
      );
      expect(await fallbackAccess.textDeniedFileIds([FILE_1, FILE_2])).toEqual(new Set([FILE_1]));
      expect(fallbackRepo.letterIdsByFileId).toHaveBeenCalledTimes(2);
    });

    it('TaskChatConfidentialFileAccess: батч taskIdsByFileIds, фолбэк и fail-closed', async () => {
      const batchRepo = {
        taskIdsByFileIds: vi.fn(
          async () =>
            new Map([
              [FILE_1, [TASK_1]],
              [FILE_2, [TASK_2]],
            ]),
        ),
        taskIdsByFileId: vi.fn(),
      };
      const tasks = { confidentialTaskIds: vi.fn(async () => new Set([TASK_1])) };
      const batchAccess = new TaskChatConfidentialFileAccess(batchRepo as never, tasks as never);

      expect(await batchAccess.textDeniedFileIds([])).toEqual(new Set());
      expect(await batchAccess.textDeniedFileIds([FILE_1, FILE_2, FILE_1])).toEqual(
        new Set([FILE_1]),
      );
      expect(batchRepo.taskIdsByFileIds).toHaveBeenCalledWith([FILE_1, FILE_2], undefined);
      expect(batchRepo.taskIdsByFileId).not.toHaveBeenCalled();

      const failClosedAccess = new TaskChatConfidentialFileAccess(batchRepo as never, {} as never);
      expect(await failClosedAccess.textDeniedFileIds([FILE_1, FILE_2])).toEqual(
        new Set([FILE_1, FILE_2]),
      );

      const fallbackRepo = {
        taskIdsByFileId: vi.fn(async (id: string) => (id === FILE_2 ? [TASK_1] : [])),
      };
      const fallbackAccess = new TaskChatConfidentialFileAccess(
        fallbackRepo as never,
        tasks as never,
      );
      expect(await fallbackAccess.textDeniedFileIds([FILE_1, FILE_2])).toEqual(new Set([FILE_2]));
      expect(fallbackRepo.taskIdsByFileId).toHaveBeenCalledTimes(2);
    });
  });

  describe('TaskChatService.syncByProject, TaskUpdatedChatHandler и ProjectChatHandlers', () => {
    it('TaskChatService.syncByProject синхронизирует все задачи проекта', async () => {
      const repo = {
        findTaskIdsByProject: vi.fn(async () => [TASK_1, TASK_2]),
        find: vi.fn(async () => null),
      };
      const txRunner = { run: vi.fn((fn: (tx: unknown) => Promise<unknown>) => fn({})) };
      const service = new TaskChatService(
        repo as never,
        txRunner as never,
        { emit: vi.fn() } as never,
        { roster: vi.fn(async () => null), projectIdAndClosed: vi.fn(async () => null) } as never,
      );
      const syncSpy = vi.spyOn(service, 'sync').mockResolvedValue(null);

      await service.syncByProject(PROJECT_ID, USER_ID);
      expect(repo.findTaskIdsByProject).toHaveBeenCalledWith(
        PROJECT_ID,
        expect.anything(),
        undefined,
      );
      expect(syncSpy).toHaveBeenCalledWith(TASK_1, USER_ID);
      expect(syncSpy).toHaveBeenCalledWith(TASK_2, USER_ID);
    });

    it('TaskUpdatedChatHandler (fields: [projectId]) и ProjectChatHandlers (только для секретных проектов)', async () => {
      const taskChatMock = {
        sync: vi.fn(async () => 'conv-1'),
        touch: vi.fn(async () => undefined),
      };
      const flags = { isEnabled: vi.fn(async () => true) };
      const taskHandler = new TaskUpdatedChatHandler(taskChatMock as never, flags as never);
      await taskHandler.handle({
        type: TASK_EVENTS.UPDATED,
        actorId: USER_ID,
        payload: { taskId: TASK_1, fields: ['projectId'] },
      } as unknown as DomainEvent<{ taskId?: string; fields?: string[] }>);
      expect(taskChatMock.sync).toHaveBeenCalledWith(TASK_1, USER_ID);

      const projectChat = {
        sync: vi.fn(),
        renamed: vi.fn(),
        syncStatus: vi.fn(),
        emitProjectActivity: vi.fn(),
      };
      const taskChatSync = { syncByProject: vi.fn(async () => undefined) };
      const projectsWith = (visibility: 'open' | 'secret') => ({
        knowledgeStates: vi.fn(
          async () => new Map([[PROJECT_ID, { status: 'active', visibility, name: 'P' }]]),
        ),
      });
      const openHandlers = new ProjectChatHandlers(
        projectChat as never,
        flags as never,
        taskChatSync as never,
        projectsWith('open') as never,
      );
      await openHandlers.participantsChanged({
        type: PROJECT_EVENTS.PARTICIPANTS_CHANGED,
        actorId: USER_ID,
        payload: { projectId: PROJECT_ID },
      } as unknown as DomainEvent<Record<string, unknown>>);
      expect(projectChat.sync).toHaveBeenCalledWith(PROJECT_ID, USER_ID);
      expect(taskChatSync.syncByProject).not.toHaveBeenCalled();

      const handlers = new ProjectChatHandlers(
        projectChat as never,
        flags as never,
        taskChatSync as never,
        projectsWith('secret') as never,
      );

      await handlers.participantsChanged({
        type: PROJECT_EVENTS.PARTICIPANTS_CHANGED,
        actorId: USER_ID,
        payload: { projectId: PROJECT_ID, removedUserIds: [USER_ID] },
      } as unknown as DomainEvent<Record<string, unknown>>);
      expect(taskChatSync.syncByProject).toHaveBeenCalledWith(PROJECT_ID, USER_ID, [USER_ID]);

      taskChatSync.syncByProject.mockClear();
      await handlers.updated({
        type: PROJECT_EVENTS.UPDATED,
        actorId: USER_ID,
        payload: { projectId: PROJECT_ID, fields: ['description'] },
      } as unknown as DomainEvent<Record<string, unknown>>);
      expect(taskChatSync.syncByProject).not.toHaveBeenCalled();

      await handlers.updated({
        type: PROJECT_EVENTS.UPDATED,
        actorId: USER_ID,
        payload: { projectId: PROJECT_ID, fields: ['visibility'] },
      } as unknown as DomainEvent<Record<string, unknown>>);
      expect(taskChatSync.syncByProject).toHaveBeenCalledWith(PROJECT_ID, USER_ID);
    });
  });

  describe('resolveChatConversationMeta', () => {
    it('project_channel открытого проекта → confidential: false; секретного или без projects → confidential: true', async () => {
      const conv = {
        type: 'project_channel',
        title: 'Канал проекта',
        taskId: null,
        letterId: null,
        projectId: PROJECT_ID,
      };
      const stateOf = (visibility: 'open' | 'secret') => ({
        knowledgeStates: vi.fn(
          async () => new Map([[PROJECT_ID, { status: 'active', visibility, name: 'P' }]]),
        ),
      });
      expect(
        await resolveChatConversationMeta(conv, { projects: stateOf('open') as never }),
      ).toEqual({
        type: 'project_channel',
        label: 'Канал проекта',
        confidential: false,
        deleted: false,
      });
      expect(
        (await resolveChatConversationMeta(conv, { projects: stateOf('secret') as never }))
          .confidential,
      ).toBe(true);
      expect(
        (
          await resolveChatConversationMeta(conv, {
            projects: { knowledgeStates: vi.fn(async () => new Map()) } as never,
          })
        ).confidential,
      ).toBe(true);
      expect((await resolveChatConversationMeta(conv, {})).confidential).toBe(true);
    });
  });
});
