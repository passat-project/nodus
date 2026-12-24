import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { MessageActionsService } from './message-actions.service.js';
import { MessagePinsService } from './message-pins.service.js';
import { MessageReactionsService } from './message-reactions.service.js';
import { executeSendInTx } from './messages-send-tx.helper.js';
import { MessagesService } from './messages.service.js';

const ACTOR = { id: 'u-1', permissions: ['task.view'] as readonly string[] };
const TASK_CONV = 'conv-task-1';
const GROUP_CONV = 'conv-group-1';
const TASK_ID = 'task-1';

/**
 * Синхронная проверка `TASK_CHAT_READER.canView` для бесед `type === 'task'` (#1714):
 * даже если строка в `conversation_members` ещё не очищена асинхронно, отказ `canView`
 * закрывает чтение, квитанции, lookup, отправку, правку, пересылку, закрепы и реакции с 404
 * строго ДО открытия транзакции `txRunner.run`.
 */
describe('W3-01: синхронная проверка TASK_CHAT_READER.canView в сообщениях (#1714)', () => {
  function makeMessagesService(opts: {
    convType?: string;
    taskId?: string | null;
    canView?: boolean;
  }) {
    const convType = opts.convType ?? 'task';
    const taskId = opts.taskId === undefined ? TASK_ID : opts.taskId;
    const repo = {
      listPage: vi.fn(async () => ({ rows: [], hasMore: false })),
      findLiveByIdsInConversation: vi.fn(async () => []),
      findByIdInConversation: vi.fn(async () => null),
    };
    const conversations = {
      findMembership: vi.fn(async () => ({ role: 'member' })),
      findTypeAndPermissions: vi.fn(async () => ({
        id: TASK_CONV,
        type: convType,
        systemKey: null,
        permissions: null,
        projectId: null,
        taskId,
        letterId: null,
      })),
      findTaskId: vi.fn(async () => taskId),
      listMembers: vi.fn(async () => []),
    };
    const mapper = { toDtos: vi.fn(async () => []), toFreshDto: vi.fn(async () => ({})) };
    const txRunner = {
      run: vi.fn(async <T>(fn: (tx: TransactionClient) => Promise<T>) =>
        fn({} as TransactionClient),
      ),
    };
    const taskChat = {
      canView: vi.fn(async () => opts.canView ?? false),
      isDecider: vi.fn(async () => false),
      confidentialTaskIds: vi.fn(async () => new Set<string>()),
      isPublicToProject: vi.fn(async () => true),
    };
    const service = new MessagesService(
      repo as never,
      repo as never,
      repo as never,
      repo as never,
      {} as never,
      conversations as never,
      conversations as never,
      conversations as never,
      mapper as never,
      txRunner as never,
      { emit: vi.fn(async () => undefined) } as never,
      {
        findRefs: vi.fn(async () => []),
        filterActiveUserIds: vi.fn(async (ids: string[]) => ids),
      } as never,
      { upsert: vi.fn(), advanceReadCursor: vi.fn() } as never,
      { advance: vi.fn() } as never,
      {} as never,
      {} as never,
      { enqueue: vi.fn(async () => undefined) } as never,
      { canPost: vi.fn(async () => true) } as never,
      taskChat as never,
    );
    return { service, repo, conversations, txRunner, taskChat };
  }

  it('MessagesService.list: отказ taskChat.canView возвращает 404, разрешение отдаёт ленту', async () => {
    const denied = makeMessagesService({ canView: false });
    await expect(denied.service.list(ACTOR, TASK_CONV, { limit: 20 })).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
      message: 'Conversation not found',
    });
    expect(denied.taskChat.canView).toHaveBeenCalledWith(TASK_ID, ACTOR);
    expect(denied.repo.listPage).not.toHaveBeenCalled();

    const allowed = makeMessagesService({ canView: true });
    await expect(allowed.service.list(ACTOR, TASK_CONV, { limit: 20 })).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    expect(allowed.taskChat.canView).toHaveBeenCalledWith(TASK_ID, ACTOR);
    expect(allowed.repo.listPage).toHaveBeenCalledTimes(1);

    const group = makeMessagesService({ convType: 'group', taskId: null, canView: false });
    await expect(group.service.list(ACTOR, GROUP_CONV, { limit: 20 })).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
    expect(group.taskChat.canView).not.toHaveBeenCalled();
  });

  it('MessagesService.readConversation, lookup, send, edit: 404 ДО открытия транзакции при canView=false', async () => {
    const { service, txRunner, taskChat } = makeMessagesService({ canView: false });

    await expect(service.readConversation(ACTOR, TASK_CONV, 5)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
      message: 'Conversation not found',
    });
    await expect(service.lookup(ACTOR, TASK_CONV, ['m-1'])).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
      message: 'Conversation not found',
    });
    await expect(service.send(ACTOR, TASK_CONV, { text: 'привет' }, 'k-1')).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
      message: 'Conversation not found',
    });
    await expect(service.edit(ACTOR, TASK_CONV, 'm-1', { text: 'правка' })).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
      message: 'Conversation not found',
    });

    expect(taskChat.canView).toHaveBeenCalledTimes(4);
    expect(taskChat.canView).toHaveBeenCalledWith(TASK_ID, ACTOR);
    expect(txRunner.run).not.toHaveBeenCalled();
  });

  it('executeSendInTx: явный флаг taskCanView=false отклоняет отправку с 404 без записи', async () => {
    const writes = { findExisting: vi.fn(), insertMessage: vi.fn(), allocateSeqs: vi.fn() };
    const conversations = { findMembership: vi.fn(async () => ({ role: 'member' })) };
    await expect(
      executeSendInTx({ writes, conversations } as never, {} as TransactionClient, {
        actor: ACTOR,
        conversationId: TASK_CONV,
        body: { text: 'привет' },
        clientMessageId: 'k-1',
        mentionMatches: [],
        everMentioned: [],
        confidential: false,
        skipOcr: false,
        taskCanView: false,
      }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND, message: 'Conversation not found' });
    expect(writes.findExisting).not.toHaveBeenCalled();
    expect(writes.insertMessage).not.toHaveBeenCalled();
  });

  it('MessageActionsService.forward: 404 ДО транзакции при canView=false у источника или цели', async () => {
    const makeForward = (deniedConvId: string) => {
      const txRunner = { run: vi.fn() };
      const conversations = {
        findMembership: vi.fn(async () => ({ role: 'member' })),
        findTypeAndPermissions: vi.fn(async (id: string) =>
          id === deniedConvId
            ? {
                id,
                type: 'task',
                systemKey: null,
                permissions: null,
                projectId: null,
                taskId: TASK_ID,
                letterId: null,
              }
            : {
                id,
                type: 'group',
                systemKey: null,
                permissions: null,
                projectId: null,
                taskId: null,
                letterId: null,
              },
        ),
      };
      const taskChat = { canView: vi.fn(async () => false) };
      const service = new MessageActionsService(
        {} as never,
        {} as never,
        conversations as never,
        conversations as never,
        {} as never,
        txRunner as never,
        { emit: vi.fn() } as never,
        { findRefs: vi.fn(async () => []) } as never,
        {} as never,
        {} as never,
        { canPost: vi.fn(async () => true) } as never,
        undefined,
        taskChat as never,
      );
      return { service, txRunner, taskChat };
    };

    const fromTask = makeForward(TASK_CONV);
    await expect(
      fromTask.service.forward(
        ACTOR,
        GROUP_CONV,
        { sourceConversationId: TASK_CONV, messageIds: ['m-1'] },
        'fwd-1',
      ),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND, message: 'Conversation not found' });
    expect(fromTask.taskChat.canView).toHaveBeenCalledWith(TASK_ID, ACTOR);
    expect(fromTask.txRunner.run).not.toHaveBeenCalled();

    const toTask = makeForward(TASK_CONV);
    await expect(
      toTask.service.forward(
        ACTOR,
        TASK_CONV,
        { sourceConversationId: GROUP_CONV, messageIds: ['m-1'] },
        'fwd-2',
      ),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND, message: 'Conversation not found' });
    expect(toTask.taskChat.canView).toHaveBeenCalledWith(TASK_ID, ACTOR);
    expect(toTask.txRunner.run).not.toHaveBeenCalled();
  });

  it('MessagePinsService: listPins, pin и unpin возвращают 404 ДО транзакции при canView=false', async () => {
    const pins = { listWithMessages: vi.fn(), pin: vi.fn(), unpin: vi.fn() };
    const txRunner = { run: vi.fn() };
    const conversations = {
      findMembership: vi.fn(async () => ({ role: 'owner' })),
      findTypeAndPermissions: vi.fn(async () => ({
        id: TASK_CONV,
        type: 'task',
        systemKey: null,
        permissions: null,
        projectId: null,
        taskId: TASK_ID,
        letterId: null,
      })),
    };
    const taskChat = { canView: vi.fn(async () => false) };
    const service = new MessagePinsService(
      {} as never,
      pins as never,
      conversations as never,
      {} as never,
      txRunner as never,
      { emit: vi.fn() } as never,
      { findRefs: vi.fn(async () => []) } as never,
      undefined,
      taskChat as never,
    );

    await expect(service.listPins(ACTOR, TASK_CONV)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
      message: 'Conversation not found',
    });
    await expect(service.pin(ACTOR, TASK_CONV, 'm-1')).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
      message: 'Conversation not found',
    });
    await expect(service.unpin(ACTOR, TASK_CONV, 'm-1')).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
      message: 'Conversation not found',
    });
    expect(taskChat.canView).toHaveBeenCalledTimes(3);
    expect(taskChat.canView).toHaveBeenCalledWith(TASK_ID, ACTOR);
    expect(txRunner.run).not.toHaveBeenCalled();
    expect(pins.listWithMessages).not.toHaveBeenCalled();
    expect(pins.pin).not.toHaveBeenCalled();
    expect(pins.unpin).not.toHaveBeenCalled();
  });

  it('MessageReactionsService.toggleReaction: 404 ДО транзакции при canView=false', async () => {
    const reactionsRepo = { addReaction: vi.fn(), removeReaction: vi.fn() };
    const txRunner = { run: vi.fn() };
    const conversations = {
      findMembership: vi.fn(async () => ({ role: 'member' })),
      findTypeAndPermissions: vi.fn(async () => ({
        id: TASK_CONV,
        type: 'task',
        systemKey: null,
        permissions: null,
        projectId: null,
        taskId: TASK_ID,
        letterId: null,
      })),
    };
    const taskChat = { canView: vi.fn(async () => false) };
    const service = new MessageReactionsService(
      {} as never,
      reactionsRepo as never,
      conversations as never,
      txRunner as never,
      { emit: vi.fn() } as never,
      undefined,
      taskChat as never,
    );

    await expect(
      service.toggleReaction(ACTOR, TASK_CONV, 'm-1', { emoji: '👍', remove: false }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND, message: 'Conversation not found' });
    expect(taskChat.canView).toHaveBeenCalledWith(TASK_ID, ACTOR);
    expect(txRunner.run).not.toHaveBeenCalled();
    expect(reactionsRepo.addReaction).not.toHaveBeenCalled();
  });
});
