import { ErrorCode } from '@nodus/contracts';
import { describe, expect, it, vi } from 'vitest';

import { loadReadableConversationRow } from '../conversations/project-feed-access.helper.js';
import { PollExportService } from '../polls/poll-export.service.js';
import { PollOptionsService } from '../polls/poll-options.service.js';
import { PollsService } from '../polls/polls.service.js';
import { resolveVaultReadAccess } from '../vault/vault-read-access.helper.js';
import { VoiceListenService } from '../voice/voice-listen.service.js';
import { VoiceTranscribeService } from '../voice/voice-transcribe.service.js';
import { MessagesDeleteService } from './messages-delete.service.js';
import { assertTaskConversationsAccess } from './task-conversation-access.helper.js';
import { ThreadWatchService } from './thread-watch.service.js';

const ACTOR = { id: 'u-1', permissions: ['task.view'] as readonly string[] };
const CONV = 'conv-task-1';
const TASK_ID = 'task-1';
const MSG_ID = 'msg-1';
const NOT_FOUND = { code: ErrorCode.NOT_FOUND, message: 'Conversation not found' };

/** Мок репозитория бесед для беседы задачи, где строка membership ещё не очищена. */
function makeTaskConversations() {
  return {
    findMembership: vi.fn(async () => ({ role: 'owner', userId: ACTOR.id })),
    findTypeAndPermissions: vi.fn(async () => ({
      id: CONV,
      type: 'task',
      systemKey: null,
      permissions: null,
      projectId: 'proj-secret',
      taskId: TASK_ID,
      letterId: null,
    })),
    findTaskId: vi.fn(async () => TASK_ID),
    findListItem: vi.fn(async () => ({ id: CONV, type: 'task', task_id: TASK_ID })),
    findListItemAsReader: vi.fn(async () => null),
    listMembers: vi.fn(async () => []),
  };
}

describe('Синхронная защита соседних эндпоинтов chat для бесед задач (#1714)', () => {
  it('assertTaskConversationsAccess вызывает батчевый canViewMany и отклоняет 404 при недоступной задаче', async () => {
    const conversations = {
      findTypeAndPermissions: vi.fn(async (id: string) => ({
        id,
        type: 'task',
        taskId: id === 'c1' ? 't1' : 't2',
      })),
    };
    const taskChat = {
      canView: vi.fn(async () => true),
      canViewMany: vi.fn(async () => new Set(['t1'])),
    };
    await expect(
      assertTaskConversationsAccess(conversations as never, taskChat, ['c1', 'c2', 'c1'], ACTOR),
    ).rejects.toMatchObject(NOT_FOUND);
    expect(taskChat.canViewMany).toHaveBeenCalledTimes(1);
    expect(taskChat.canViewMany).toHaveBeenCalledWith(['t1', 't2'], ACTOR);
    expect(taskChat.canView).not.toHaveBeenCalled();
  });

  it('MessagesDeleteService.delete и batchDelete: 404 ДО транзакции при canView=false', async () => {
    const conversations = makeTaskConversations();
    const txRunner = { run: vi.fn() };
    const taskChat = { canView: vi.fn(async () => false) };
    const service = new MessagesDeleteService(
      {} as never,
      {} as never,
      conversations as never,
      txRunner as never,
      { emit: vi.fn() } as never,
      {} as never,
      {} as never,
      { append: vi.fn() } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      taskChat as never,
    );

    await expect(service.delete(ACTOR.id, CONV, MSG_ID, ACTOR.permissions)).rejects.toMatchObject(
      NOT_FOUND,
    );
    await expect(
      service.batchDelete(ACTOR.id, CONV, [MSG_ID], ACTOR.permissions),
    ).rejects.toMatchObject(NOT_FOUND);
    expect(taskChat.canView).toHaveBeenCalledTimes(2);
    expect(taskChat.canView).toHaveBeenCalledWith(TASK_ID, ACTOR);
    expect(txRunner.run).not.toHaveBeenCalled();
  });

  it('resolveVaultReadAccess: ветка membership отклоняет 404 при canView=false и пропускает при true', async () => {
    const conversations = makeTaskConversations();
    const deniedTaskChat = {
      canView: vi.fn(async () => false),
      isDecider: vi.fn(async () => false),
    };
    await expect(
      resolveVaultReadAccess(
        { conversations: conversations as never, taskChat: deniedTaskChat as never },
        ACTOR,
        CONV,
      ),
    ).rejects.toMatchObject(NOT_FOUND);
    expect(deniedTaskChat.canView).toHaveBeenCalledWith(TASK_ID, ACTOR);

    const allowedTaskChat = {
      canView: vi.fn(async () => true),
      isDecider: vi.fn(async () => false),
      confidentialTaskIds: vi.fn(async () => new Set<string>()),
    };
    await expect(
      resolveVaultReadAccess(
        { conversations: conversations as never, taskChat: allowedTaskChat as never },
        ACTOR,
        CONV,
      ),
    ).resolves.toEqual({ canForward: true });

    // Тихий зритель задачи вне membership (#1961): чтение витрины без пересылки.
    conversations.findMembership.mockResolvedValueOnce(null as never);
    await expect(
      resolveVaultReadAccess(
        { conversations: conversations as never, taskChat: allowedTaskChat as never },
        ACTOR,
        CONV,
      ),
    ).resolves.toEqual({ canForward: false });
  });

  it('loadReadableConversationRow: отсекает 404 участника беседы задачи при canView=false', async () => {
    const conversations = makeTaskConversations();
    const deniedTaskChat = {
      canView: vi.fn(async () => false),
      isDecider: vi.fn(async () => false),
      confidentialTaskIds: vi.fn(async () => new Set<string>()),
      projectIdAndClosed: vi.fn(async () => null),
    };
    await expect(
      loadReadableConversationRow(
        { conversations: conversations as never, taskChat: deniedTaskChat as never },
        CONV,
        ACTOR,
      ),
    ).rejects.toMatchObject(NOT_FOUND);
    expect(deniedTaskChat.canView).toHaveBeenCalledWith(TASK_ID, ACTOR);

    const allowedTaskChat = { ...deniedTaskChat, canView: vi.fn(async () => true) };
    const result = await loadReadableConversationRow(
      { conversations: conversations as never, taskChat: allowedTaskChat as never },
      CONV,
      ACTOR,
    );
    expect(result.row.id).toBe(CONV);
  });

  it('VoiceTranscribeService.retry и VoiceListenService.markListened: 404 ДО транзакции при canView=false', async () => {
    const conversations = makeTaskConversations();
    const txRunner = { run: vi.fn() };
    const taskChat = { canView: vi.fn(async () => false) };
    const transcribe = new VoiceTranscribeService(
      { isAvailable: vi.fn(() => true), transcribe: vi.fn() },
      {} as never,
      conversations as never,
      { enqueueRetry: vi.fn() } as never,
      txRunner as never,
      { emit: vi.fn() } as never,
      { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() } as never,
      undefined,
      taskChat as never,
    );
    await expect(transcribe.retry(ACTOR, CONV, MSG_ID, 'att-1')).rejects.toMatchObject(NOT_FOUND);

    const listen = new VoiceListenService(
      conversations as never,
      { findByIdInConversation: vi.fn(), attachmentsFor: vi.fn() } as never,
      { markListened: vi.fn() } as never,
      txRunner as never,
      { emit: vi.fn() } as never,
      taskChat as never,
    );
    await expect(listen.markListened(ACTOR, CONV, MSG_ID)).rejects.toMatchObject(NOT_FOUND);

    expect(taskChat.canView).toHaveBeenCalledTimes(2);
    expect(taskChat.canView).toHaveBeenCalledWith(TASK_ID, ACTOR);
    expect(txRunner.run).not.toHaveBeenCalled();
  });

  it('ThreadWatchService.threadStates и watchThread: 404 ДО транзакции при canView=false', async () => {
    const conversations = makeTaskConversations();
    const txRunner = { run: vi.fn() };
    const taskChat = { canView: vi.fn(async () => false) };
    const threadParticipants = { states: vi.fn(), findLastRead: vi.fn() };
    const service = new ThreadWatchService(
      {} as never,
      conversations as never,
      txRunner as never,
      threadParticipants as never,
      taskChat as never,
    );

    await expect(service.threadStates(ACTOR, CONV)).rejects.toMatchObject(NOT_FOUND);
    await expect(service.watchThread(ACTOR, CONV, MSG_ID)).rejects.toMatchObject(NOT_FOUND);
    expect(taskChat.canView).toHaveBeenCalledTimes(2);
    expect(taskChat.canView).toHaveBeenCalledWith(TASK_ID, ACTOR);
    expect(txRunner.run).not.toHaveBeenCalled();
    expect(threadParticipants.states).not.toHaveBeenCalled();
  });

  it('PollsService, PollOptionsService и PollExportService: 404 ДО транзакции при canView=false', async () => {
    const conversations = makeTaskConversations();
    const txRunner = { run: vi.fn() };
    const taskChat = { canView: vi.fn(async () => false) };
    const messages = { findByIdInConversation: vi.fn() };
    const exporter = new PollExportService(
      {} as never,
      messages as never,
      conversations as never,
      {} as never,
      taskChat as never,
    );
    const polls = new PollsService(
      {} as never,
      messages as never,
      conversations as never,
      txRunner as never,
      { emit: vi.fn() } as never,
      exporter,
      {} as never,
      taskChat as never,
    );
    const options = new PollOptionsService(
      {} as never,
      messages as never,
      conversations as never,
      txRunner as never,
      { emit: vi.fn() } as never,
      taskChat as never,
    );

    await expect(polls.vote(ACTOR, CONV, MSG_ID, { optionIds: ['o1'] })).rejects.toMatchObject(
      NOT_FOUND,
    );
    await expect(polls.withdrawVote(ACTOR, CONV, MSG_ID)).rejects.toMatchObject(NOT_FOUND);
    await expect(polls.close(ACTOR, CONV, MSG_ID)).rejects.toMatchObject(NOT_FOUND);
    await expect(
      polls.edit(ACTOR, CONV, MSG_ID, {
        question: 'Q',
        options: ['A', 'B'],
        multiple: false,
        anonymous: false,
        revote: true,
        allowAddOptions: false,
      }),
    ).rejects.toMatchObject(NOT_FOUND);
    await expect(polls.voters(ACTOR, CONV, MSG_ID)).rejects.toMatchObject(NOT_FOUND);
    await expect(polls.export(ACTOR, CONV, MSG_ID)).rejects.toMatchObject(NOT_FOUND);
    await expect(options.addOption(ACTOR, CONV, MSG_ID, { text: 'C' })).rejects.toMatchObject(
      NOT_FOUND,
    );

    expect(taskChat.canView).toHaveBeenCalledTimes(7);
    expect(taskChat.canView).toHaveBeenCalledWith(TASK_ID, ACTOR);
    expect(txRunner.run).not.toHaveBeenCalled();
    expect(messages.findByIdInConversation).not.toHaveBeenCalled();
  });
});
