import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, TASK_EVENTS } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { LetterChatFileAccessRepository } from '../file-access/letter-chat-file-access.repository.js';
import { AttachmentsRepository } from '../messages/attachments.repository.js';
import { MessageActionsService } from '../messages/message-actions.service.js';
import { MessagesDeleteService } from '../messages/messages-delete.service.js';
import { purgeOrphanAttachmentsAfterEdit } from '../messages/messages-edit-attachments.js';
import { isConfidentialConversation } from '../messages/messages-send-prepare.js';
import { TaskDeletedChatHandler, TaskUpdatedChatHandler } from './task-chat.handlers.js';
import { TaskChatRepository } from './task-chat.repository.js';

describe('ADR-0050 в чатах задач, пересылке и очистке осиротевших вложений (#1264)', () => {
  it('TaskDeletedChatHandler и TaskUpdatedChatHandler синхронизируют состав и тему без дублирования очистки OCR', async () => {
    const mockRunner = { run: vi.fn(async () => undefined) };
    const mockTaskChat = {
      sync: vi.fn(async () => null),
      touch: vi.fn(async () => undefined),
    };
    const deletedHandler = new TaskDeletedChatHandler(mockRunner as never);
    await deletedHandler.handle({
      id: 'e1',
      type: TASK_EVENTS.DELETED,
      actorId: 'u1',
      aggregateType: 'task',
      aggregateId: 'task-1',
      payload: { taskId: 'task-1' },
      createdAt: new Date().toISOString(),
    });
    expect(mockRunner.run).toHaveBeenCalledOnce();

    const updatedHandler = new TaskUpdatedChatHandler(
      mockTaskChat as never,
      { isEnabled: vi.fn(async () => true) } as never,
    );
    await updatedHandler.handle({
      id: 'e2',
      type: TASK_EVENTS.UPDATED,
      actorId: 'u1',
      aggregateType: 'task',
      aggregateId: 'task-1',
      payload: { taskId: 'task-1', fields: ['confidential', 'title'] },
      createdAt: new Date().toISOString(),
    });
    expect(mockTaskChat.touch).toHaveBeenCalledWith('task-1', 'u1');
  });

  it('MessageActionsService.forward запрещает пересылку из конфиденциальной беседы наружу (403 без оракула)', async () => {
    const conversations = {
      findMembership: vi.fn(async () => ({ role: 'owner' })),
      findLetterId: vi.fn(async () => null),
      findTaskId: vi.fn(async () => 'task-secret'),
    };
    const taskChat = { confidentialTaskIds: vi.fn(async () => new Set(['task-secret'])) };
    const service = new MessageActionsService(
      { findExistingByKeys: vi.fn(async () => []) } as never,
      { findExistingByKeys: vi.fn(async () => []) } as never,
      conversations as never,
      {} as never,
      {} as never,
      { run: async (fn: (tx: unknown) => Promise<unknown>) => fn({}) } as never,
      { emit: vi.fn() } as never,
      { findRefs: vi.fn(async () => []), filterActiveUserIds: vi.fn(async () => []) } as never,
      {} as never,
      {} as never,
      { canPost: vi.fn(async () => true) } as never,
      undefined,
      taskChat as never,
    );

    await expect(
      service.forward(
        { id: 'u1', permissions: [] },
        'conv-target',
        { sourceConversationId: 'conv-secret', messageIds: ['m1'] },
        'idem-1',
      ),
    ).rejects.toThrow(DomainException);

    // Проверка, что не-участник получает 404 (без оракула конфиденциальности).
    conversations.findMembership
      .mockResolvedValueOnce({ role: 'owner' })
      .mockResolvedValueOnce(null as never);
    await expect(
      service.forward(
        { id: 'u2', permissions: [] },
        'conv-target',
        { sourceConversationId: 'conv-secret', messageIds: ['m1'] },
        'idem-2',
      ),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
  });

  it('MessagesDeleteService, purgeOrphanAttachmentsAfterEdit и репозитории чистят только осиротевшие fileId', async () => {
    const prisma = {
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ file_id: 'f-still-used' }])
        .mockResolvedValueOnce([{ taskId: 'task-9' }])
        .mockResolvedValueOnce([{ file_id: 'f-task' }]),
    };
    const attRepo = new AttachmentsRepository(prisma as never);
    expect(await attRepo.findUnusedFileIds(['f-still-used', 'f-orphan'])).toEqual(['f-orphan']);

    const fileAccessRepo = new LetterChatFileAccessRepository(prisma as never);
    expect(await fileAccessRepo.taskIdsByFileId('f-1')).toEqual(['task-9']);

    const taskChatRepo = new TaskChatRepository();
    expect(await taskChatRepo.attachmentFileIds(prisma as never, 'conv-1')).toEqual(['f-task']);

    const purger = { purgeByFileIds: vi.fn(async () => 1) };
    await purgeOrphanAttachmentsAfterEdit(
      { findUnusedFileIds: vi.fn(async () => ['f-orphan']) },
      purger,
      ['f-orphan'],
    );
    expect(purger.purgeByFileIds).toHaveBeenCalledWith(['f-orphan']);

    const delService = new MessagesDeleteService(
      {
        findByIdInConversation: vi.fn(async () => ({
          id: 'm1',
          authorId: 'u1',
          deletedAt: null,
        })),
        attachmentsFor: vi.fn(async () => [{ fileId: 'f-del' }]),
      } as never,
      {
        hasLiveReplies: vi.fn(async () => false),
        tombstone: vi.fn(async () => ({ id: 'm1', authorId: 'u1', replyToId: null })),
        deletePinByMessage: vi.fn(async () => undefined),
        markRepliesDeleted: vi.fn(async () => undefined),
        obliterateTombstone: vi.fn(async () => false),
      } as never,
      {
        findMembership: vi.fn(async () => ({ role: 'member' })),
        isNotesConversation: vi.fn(async () => false),
        listMembers: vi.fn(async () => []),
      } as never,
      { run: async (fn: (tx: unknown) => Promise<unknown>) => fn({}) } as never,
      { emit: vi.fn(async () => undefined) } as never,
      { deleteByMessage: vi.fn(async () => []) } as never,
      { applyMessageDeleted: vi.fn(async () => undefined) } as never,
      { append: vi.fn(async () => undefined) } as never,
      { findUnusedFileIds: vi.fn(async () => ['f-del']) } as never,
      purger,
    );
    await delService.delete('u1', 'conv-1', 'm1');
    expect(purger.purgeByFileIds).toHaveBeenCalledWith(['f-del']);

    expect(
      await isConfidentialConversation(
        { findLetterId: vi.fn(async () => 'l-1') },
        { textDeniedLetterIds: vi.fn(async () => new Set(['l-1'])) },
        undefined,
        'conv-l',
      ),
    ).toBe(true);
  });

  it('MessageActionsService.forward перепроверяет конфиденциальность внутри tx и работает fail-closed (ADR-0050, #2006)', async () => {
    const tx = { tag: 'tx-fwd' };
    const findLetterId = vi.fn(async (convId: string) =>
      convId === 'conv-secret-letter' ? 'letter-secret' : null,
    );
    const findTaskId = vi.fn(async () => null);
    const letterChat = { textDeniedLetterIds: vi.fn(async () => new Set(['letter-secret'])) };
    const service = new MessageActionsService(
      { findExistingByKeys: vi.fn(async () => []) } as never,
      { findExistingByKeys: vi.fn(async () => []) } as never,
      {
        findMembership: vi.fn(async () => ({ role: 'owner' })),
        findLetterId,
        findTaskId,
      } as never,
      {} as never,
      {} as never,
      { run: async (fn: (t: unknown) => Promise<unknown>) => fn(tx) } as never,
      { emit: vi.fn() } as never,
      { findRefs: vi.fn(async () => []), filterActiveUserIds: vi.fn(async () => []) } as never,
      {} as never,
      {} as never,
      { canPost: vi.fn(async () => true) } as never,
      letterChat as never,
      undefined,
    );

    // Вынос из конфиденциальной беседы письма наружу отклоняется внутри tx с CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN.
    await expect(
      service.forward(
        { id: 'u1', permissions: [] },
        'conv-open',
        { sourceConversationId: 'conv-secret-letter', messageIds: ['m1'] },
        'idem-source-secret',
      ),
    ).rejects.toMatchObject({ code: ErrorCode.CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN });
    expect(findLetterId).toHaveBeenCalledWith('conv-secret-letter', tx);
    expect(letterChat.textDeniedLetterIds).toHaveBeenCalledWith(['letter-secret'], tx);

    // Fail-closed: без порта letterChat пересылка из беседы письма отклоняется CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN.
    const failClosedService = new MessageActionsService(
      { findExistingByKeys: vi.fn(async () => []) } as never,
      { findExistingByKeys: vi.fn(async () => []) } as never,
      {
        findMembership: vi.fn(async () => ({ role: 'owner' })),
        findLetterId: vi.fn(async (convId: string) => (convId === 'conv-letter' ? 'l-1' : null)),
        findTaskId: vi.fn(async () => null),
      } as never,
      {} as never,
      {} as never,
      { run: async (fn: (t: unknown) => Promise<unknown>) => fn(tx) } as never,
      { emit: vi.fn() } as never,
      { findRefs: vi.fn(async () => []), filterActiveUserIds: vi.fn(async () => []) } as never,
      {} as never,
      {} as never,
      { canPost: vi.fn(async () => true) } as never,
      undefined,
      undefined,
    );
    await expect(
      failClosedService.forward(
        { id: 'u1', permissions: [] },
        'conv-open',
        { sourceConversationId: 'conv-letter', messageIds: ['m1'] },
        'idem-fail-closed',
      ),
    ).rejects.toMatchObject({ code: ErrorCode.CHAT_CONFIDENTIAL_FORWARD_FORBIDDEN });
  });
});
