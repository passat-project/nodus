import { describe, expect, it, vi } from 'vitest';
import { CORRESPONDENCE_EVENTS, TASK_EVENTS, type DomainEvent } from '@nodus/contracts';

import { LetterChatFileAccessRepository } from '../file-access/letter-chat-file-access.repository.js';
import { ChatConfidentialFilesHandler } from './chat-confidential-files.handler.js';

/** Фабрика доменного события для unit-тестов обработчика ADR-0050. */
function makeEvent(
  type: string,
  payload: Record<string, unknown>,
): DomainEvent<Record<string, unknown>> {
  return {
    id: 'evt-1',
    type,
    actorId: 'user-1',
    aggregateType: type.startsWith('task.') ? 'task' : 'letter',
    aggregateId: String(payload.letterId ?? payload.taskId ?? 'agg-1'),
    payload,
    createdAt: new Date().toISOString(),
  };
}

describe('ChatConfidentialFilesHandler (ADR-0050: вложения чатов писем и задач)', () => {
  function setup() {
    const repository = {
      fileIdsByLetterId: vi.fn(async () => ['file-l1', 'file-l2']),
      fileIdsByTaskId: vi.fn(async () => ['file-t1']),
    };
    const purger = { purgeByFileIds: vi.fn(async () => 2) };
    const tasks = {
      confidentialTaskIds: vi.fn(async () => new Set(['task-secret'])),
    };
    const logger = { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const handler = new ChatConfidentialFilesHandler(
      repository as never,
      purger,
      tasks as never,
      logger as never,
    );
    return { handler, repository, purger, tasks, logger };
  }

  it('подписан на все 4 события жизненного цикла писем и задач', () => {
    expect(ChatConfidentialFilesHandler.eventTypes).toEqual([
      CORRESPONDENCE_EVENTS.LETTER_UPDATED,
      CORRESPONDENCE_EVENTS.LETTER_DELETED,
      TASK_EVENTS.UPDATED,
      TASK_EVENTS.DELETED,
    ]);
  });

  it('при LETTER_DELETED и LETTER_UPDATED (confidential=true или changes) сносит текст вложений чата письма', async () => {
    const { handler, repository, purger } = setup();

    await handler.handle(makeEvent(CORRESPONDENCE_EVENTS.LETTER_DELETED, { letterId: 'letter-1' }));
    expect(repository.fileIdsByLetterId).toHaveBeenCalledWith('letter-1');
    expect(purger.purgeByFileIds).toHaveBeenCalledWith(['file-l1', 'file-l2']);

    purger.purgeByFileIds.mockClear();
    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_UPDATED, { letterId: 'letter-2', confidential: true }),
    );
    expect(purger.purgeByFileIds).toHaveBeenCalledWith(['file-l1', 'file-l2']);

    // Изменение через changes без верхнеуровневого флага (both boolean true и string 'true').
    purger.purgeByFileIds.mockClear();
    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        letterId: 'letter-3',
        changes: [{ field: 'confidential', from: false, to: true }],
      }),
    );
    expect(purger.purgeByFileIds).toHaveBeenCalledWith(['file-l1', 'file-l2']);

    purger.purgeByFileIds.mockClear();
    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        letterId: 'letter-4',
        changes: [{ field: 'confidential', from: 'false', to: 'true' }],
      }),
    );
    expect(purger.purgeByFileIds).toHaveBeenCalledWith(['file-l1', 'file-l2']);

    // Снятие конфиденциальности или обычная правка темы (даже уже конфиденциального письма) НЕ запускает очистку.
    purger.purgeByFileIds.mockClear();
    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        letterId: 'letter-5',
        confidential: false,
        changes: [{ field: 'subject', from: 'A', to: 'B' }],
      }),
    );
    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        letterId: 'letter-6',
        confidential: true,
        changes: [{ field: 'subject', from: 'Старая тема', to: 'Новая тема' }],
      }),
    );
    expect(purger.purgeByFileIds).not.toHaveBeenCalled();
  });

  it('при TASK_DELETED и TASK_UPDATED (confidential=true или fields=[confidential]) сносит текст вложений чата задачи', async () => {
    const { handler, repository, purger, tasks } = setup();

    await handler.handle(makeEvent(TASK_EVENTS.DELETED, { taskId: 'task-1' }));
    expect(repository.fileIdsByTaskId).toHaveBeenCalledWith('task-1');
    expect(purger.purgeByFileIds).toHaveBeenCalledWith(['file-t1']);

    // Явный confidential=true чистит сразу без перепроверки через read-порт.
    purger.purgeByFileIds.mockClear();
    tasks.confidentialTaskIds.mockClear();
    await handler.handle(makeEvent(TASK_EVENTS.UPDATED, { taskId: 'task-2', confidential: true }));
    expect(tasks.confidentialTaskIds).not.toHaveBeenCalled();
    expect(purger.purgeByFileIds).toHaveBeenCalledWith(['file-t1']);

    // fields включает 'confidential': перепроверяем статус задачи в TASK_CHAT_READER.
    purger.purgeByFileIds.mockClear();
    await handler.handle(
      makeEvent(TASK_EVENTS.UPDATED, { taskId: 'task-secret', fields: ['confidential'] }),
    );
    expect(tasks.confidentialTaskIds).toHaveBeenCalledWith(['task-secret']);
    expect(purger.purgeByFileIds).toHaveBeenCalledWith(['file-t1']);

    // Снятие флага (задача не конфиденциальна) — очистка не вызывается.
    purger.purgeByFileIds.mockClear();
    await handler.handle(
      makeEvent(TASK_EVENTS.UPDATED, { taskId: 'task-open', fields: ['confidential'] }),
    );
    expect(purger.purgeByFileIds).not.toHaveBeenCalled();

    // Правка другого поля (title) вообще не ходит в БД.
    tasks.confidentialTaskIds.mockClear();
    await handler.handle(
      makeEvent(TASK_EVENTS.UPDATED, { taskId: 'task-secret', fields: ['title'] }),
    );
    expect(tasks.confidentialTaskIds).not.toHaveBeenCalled();
    expect(purger.purgeByFileIds).not.toHaveBeenCalled();
  });

  it('не вызывает purger при отсутствии вложений в беседе и корректно читает fileIds из репозитория', async () => {
    const { handler, repository, purger } = setup();
    repository.fileIdsByLetterId.mockResolvedValueOnce([]);
    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_DELETED, { letterId: 'letter-empty' }),
    );
    expect(purger.purgeByFileIds).not.toHaveBeenCalled();

    // Проверяем оба SQL-метода репозитория LetterChatFileAccessRepository.
    const prisma = {
      $queryRaw: vi
        .fn()
        .mockResolvedValueOnce([{ fileId: 'f-letter-a' }, { fileId: 'f-letter-b' }])
        .mockResolvedValueOnce([{ fileId: 'f-task-a' }]),
    };
    const realRepo = new LetterChatFileAccessRepository(prisma as never);
    expect(await realRepo.fileIdsByLetterId('letter-1')).toEqual(['f-letter-a', 'f-letter-b']);
    expect(await realRepo.fileIdsByTaskId('task-1')).toEqual(['f-task-a']);
  });
});
