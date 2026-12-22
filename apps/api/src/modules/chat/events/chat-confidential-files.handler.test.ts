import { describe, expect, it, vi } from 'vitest';
import {
  CORRESPONDENCE_EVENTS,
  PROJECT_EVENTS,
  TASK_EVENTS,
  type DomainEvent,
} from '@nodus/contracts';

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
  function setup(withProjects = true) {
    const repository = {
      fileIdsByLetterId: vi.fn(async () => ['file-l1', 'file-l2']),
      fileIdsByTaskId: vi.fn(async () => ['file-t1']),
      fileIdsByProjectId: vi.fn(async () => ['file-p1']),
      clearVoiceTranscriptsByLetterId: vi.fn(async () => 1),
      clearVoiceTranscriptsByTaskId: vi.fn(async () => 1),
      clearVoiceTranscriptsByProjectId: vi.fn(async () => 1),
    };
    const purger = { purgeByFileIds: vi.fn(async () => 2) };
    const tasks = {
      confidentialTaskIds: vi.fn(async () => new Set(['task-secret'])),
    };
    const projects = {
      knowledgeStates: vi.fn(
        async (ids: readonly string[]) =>
          new Map(ids.map((id) => [id, { visibility: id === 'proj-open' ? 'open' : 'secret' }])),
      ),
    };
    const logger = { setContext: vi.fn(), info: vi.fn(), warn: vi.fn() };
    const handler = new ChatConfidentialFilesHandler(
      repository as never,
      purger,
      tasks as never,
      logger as never,
      withProjects ? (projects as never) : undefined,
    );
    return { handler, repository, purger, tasks, projects, logger };
  }

  it('подписан на все 5 событий жизненного цикла писем, задач и проектов (#1709)', () => {
    expect(ChatConfidentialFilesHandler.eventTypes).toEqual([
      CORRESPONDENCE_EVENTS.LETTER_UPDATED,
      CORRESPONDENCE_EVENTS.LETTER_DELETED,
      TASK_EVENTS.UPDATED,
      TASK_EVENTS.DELETED,
      PROJECT_EVENTS.UPDATED,
    ]);
  });

  it('при LETTER_DELETED и LETTER_UPDATED (confidential=true или changes) сносит текст вложений чата письма', async () => {
    const { handler, repository, purger } = setup();

    await handler.handle(makeEvent(CORRESPONDENCE_EVENTS.LETTER_DELETED, { letterId: 'letter-1' }));
    expect(repository.clearVoiceTranscriptsByLetterId).toHaveBeenCalledWith('letter-1');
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
    expect(repository.clearVoiceTranscriptsByTaskId).toHaveBeenCalledWith('task-1');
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

  it('при переносе задачи в секретный проект (fields=[projectId]) сносит текст вложений задачи', async () => {
    const { handler, purger, tasks } = setup();

    // Без строкового taskId обработчик выходит сразу.
    await handler.handle(makeEvent(TASK_EVENTS.UPDATED, { taskId: 123, fields: ['projectId'] }));
    expect(tasks.confidentialTaskIds).not.toHaveBeenCalled();

    // Задача перенесена в секретный проект (входит в confidentialTaskIds).
    await handler.handle(
      makeEvent(TASK_EVENTS.UPDATED, { taskId: 'task-secret', fields: ['projectId'] }),
    );
    expect(tasks.confidentialTaskIds).toHaveBeenCalledWith(['task-secret']);
    expect(purger.purgeByFileIds).toHaveBeenCalledWith(['file-t1']);

    // Открытый перенос не вызывает очистку.
    purger.purgeByFileIds.mockClear();
    await handler.handle(
      makeEvent(TASK_EVENTS.UPDATED, { taskId: 'task-open', fields: ['projectId'] }),
    );
    expect(purger.purgeByFileIds).not.toHaveBeenCalled();
  });

  it('при PROJECT_EVENTS.UPDATED с visibility очищает текст вложений только для не-open проектов', async () => {
    const { handler, repository, purger, projects } = setup(true);

    // Некорректный projectId или отсутствие visibility в fields игнорируются.
    await handler.handle(
      makeEvent(PROJECT_EVENTS.UPDATED, { projectId: 42, fields: ['visibility'] }),
    );
    await handler.handle(
      makeEvent(PROJECT_EVENTS.UPDATED, { projectId: 'proj-1', fields: ['name'] }),
    );
    expect(projects.knowledgeStates).not.toHaveBeenCalled();

    // Открытый проект (visibility='open') не чистится.
    await handler.handle(
      makeEvent(PROJECT_EVENTS.UPDATED, { projectId: 'proj-open', fields: ['visibility'] }),
    );
    expect(projects.knowledgeStates).toHaveBeenCalledWith(['proj-open']);
    expect(repository.fileIdsByProjectId).not.toHaveBeenCalled();
    expect(purger.purgeByFileIds).not.toHaveBeenCalled();

    // Перевод проекта в secret запускает очистку проектных чатов.
    await handler.handle(
      makeEvent(PROJECT_EVENTS.UPDATED, { projectId: 'proj-secret', fields: ['visibility'] }),
    );
    expect(projects.knowledgeStates).toHaveBeenCalledWith(['proj-secret']);
    expect(repository.clearVoiceTranscriptsByProjectId).toHaveBeenCalledWith('proj-secret');
    expect(repository.fileIdsByProjectId).toHaveBeenCalledWith('proj-secret');
    expect(purger.purgeByFileIds).toHaveBeenCalledWith(['file-p1']);

    // Без ProjectReader (опциональная зависимость) очистка всё равно выполняется.
    const noProj = setup(false);
    await noProj.handler.handle(
      makeEvent(PROJECT_EVENTS.UPDATED, { projectId: 'proj-secret', fields: ['visibility'] }),
    );
    expect(noProj.repository.fileIdsByProjectId).toHaveBeenCalledWith('proj-secret');
    expect(noProj.purger.purgeByFileIds).toHaveBeenCalledWith(['file-p1']);
  });

  it('при LETTER_UPDATED со сменой projectId на секретный проект сносит текст вложений письма (и не трогает open)', async () => {
    const { handler, repository, purger, projects } = setup(true);

    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        letterId: 'letter-open-proj',
        changes: [{ field: 'projectId', from: null, to: 'proj-open' }],
      }),
    );
    expect(projects.knowledgeStates).toHaveBeenCalledWith(['proj-open']);
    expect(repository.fileIdsByLetterId).not.toHaveBeenCalled();
    expect(purger.purgeByFileIds).not.toHaveBeenCalled();

    await handler.handle(
      makeEvent(CORRESPONDENCE_EVENTS.LETTER_UPDATED, {
        letterId: 'letter-secret-proj',
        changes: [{ field: 'projectId', from: 'proj-open', to: 'secret-proj' }],
      }),
    );
    expect(projects.knowledgeStates).toHaveBeenCalledWith(['secret-proj']);
    expect(repository.fileIdsByLetterId).toHaveBeenCalledWith('letter-secret-proj');
    expect(purger.purgeByFileIds).toHaveBeenCalledWith(['file-l1', 'file-l2']);
  });
});
