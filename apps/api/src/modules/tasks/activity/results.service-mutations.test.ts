import { describe, expect, it, vi } from 'vitest';
import { TASK_EVENTS, type AuthUser } from '@nodus/contracts';

import { ResultsService } from './results.service.js';

const TASK = {
  id: 't1',
  number: 1,
  projectId: null,
  systemState: 'active',
  creatorId: 'creator',
  assigneeId: 'u1',
  participants: [],
};

const USER = { id: 'u1', displayName: 'Иван', permissions: [] } as unknown as AuthUser;
const FILE_1 = '11111111-1111-4111-8111-111111111111';
const RES_1 = '33333333-3333-4333-8333-333333333333';
const RES_2 = '44444444-4444-4444-8444-444444444444';

/** Фабрика строки `task_results` для тестов мутаций (без дублирования полей). */
function makeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: RES_1,
    taskId: 't1',
    text: 'Текст',
    messageIds: [],
    attachmentIds: [],
    fileIds: [],
    authorId: 'u1',
    createdAt: new Date('2026-12-24T10:00:00Z'),
    updatedAt: null,
    ...overrides,
  };
}

function setup() {
  const repo = {
    listPage: vi.fn(async () => []),
    findCurrent: vi.fn(async () => null),
    findCurrentByAuthor: vi.fn(async () => null),
    countByTask: vi.fn(async () => 0),
    findById: vi.fn(async () => null),
    update: vi.fn(),
    softDelete: vi.fn(),
    findReferencedFileIds: vi.fn(async () => new Set<string>()),
  };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn({})) };
  const query = { visibleRow: vi.fn(async () => TASK) };
  const revisions = { create: vi.fn() };
  const profiles = {
    findRefs: vi.fn(async () => [{ id: 'u1', displayName: 'Иван', avatarUrl: null }]),
  };
  const messages = { taskMessages: vi.fn(async () => []) };
  const press = { syncResult: vi.fn(async () => void 0) };
  const attachments = {
    findLiveByTaskAndFileIds: vi.fn(async (_taskId: string, ids: string[]) =>
      ids.map((fileId, i) => ({ id: `att-${i}`, fileId, scope: 'result' })),
    ),
    detachResultFilesByFileIds: vi.fn(async (_taskId: string, ids: string[]) => [...ids]),
  };
  const fileReader = {
    refs: vi.fn(async (ids: string[]) =>
      ids.map((id) => ({ id, name: 'doc.pdf', mime: 'application/pdf', size: 1024, version: 1 })),
    ),
  };
  const signedUrls = {
    fileContentUrl: vi.fn((id: string) => `/signed/${id}`),
    fileDerivativeUrl: vi.fn((id: string) => `/signed/${id}/pdf`),
  };
  const fileStorage = { trash: vi.fn(async () => ({ affectedIds: [] })) };
  const tasksRepo = { lock: vi.fn(async () => void 0) };
  const eventBus = { emit: vi.fn(async () => void 0) };

  const service = new ResultsService(
    repo as never,
    txRunner as never,
    query as never,
    revisions as never,
    profiles as never,
    messages as never,
    press as never,
    undefined,
    attachments as never,
    fileReader as never,
    signedUrls as never,
    fileStorage as never,
    tasksRepo as never,
    eventBus as never,
  );
  return { service, repo, query, messages, press, attachments, fileStorage, eventBus };
}

describe('ResultsService: update и remove итогов (#1848)', () => {
  it('update редактирует итог, открепляет удалённый неиспользуемый файл и эмитит task.result_updated', async () => {
    const { service, repo, attachments, fileStorage, eventBus } = setup();
    repo.findById.mockResolvedValueOnce(
      makeRow({ text: 'Старый текст', fileIds: [FILE_1] }) as never,
    );
    repo.update.mockResolvedValueOnce(
      makeRow({ text: 'Новый текст', updatedAt: new Date('2026-12-24T11:00:00Z') }) as never,
    );

    const updated = await service.update(USER, 't1', RES_1, { text: 'Новый текст', fileIds: [] });

    expect(updated.text).toBe('Новый текст');
    expect(updated.updatedAt).toBe('2026-12-24T11:00:00.000Z');
    expect(attachments.detachResultFilesByFileIds).toHaveBeenCalledWith('t1', [FILE_1], {});
    expect(fileStorage.trash).toHaveBeenCalledWith([FILE_1], expect.any(Object));
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      TASK_EVENTS.RESULT_UPDATED,
      expect.objectContaining({ taskId: 't1', resultId: RES_1 }),
      expect.any(Object),
    );
  });

  it('remove мягко удаляет итог, чистит неиспользуемые файлы и возвращает предыдущий итог + счётчик', async () => {
    const { service, repo, press, attachments, fileStorage, eventBus } = setup();
    const removedRow = makeRow({ text: 'Удаляемый', fileIds: [FILE_1] });
    const prevRow = makeRow({
      id: RES_2,
      text: 'Предыдущий живой',
      createdAt: new Date('2026-12-23T12:00:00Z'),
    });
    repo.findById.mockResolvedValueOnce(removedRow as never);
    repo.findCurrentByAuthor
      .mockResolvedValueOnce(removedRow as never)
      .mockResolvedValueOnce(prevRow as never);
    repo.findCurrent.mockResolvedValueOnce(prevRow as never);
    repo.countByTask.mockResolvedValueOnce(1);

    const out = await service.remove(USER, 't1', RES_1);

    expect(repo.softDelete).toHaveBeenCalledWith({}, RES_1);
    expect(attachments.detachResultFilesByFileIds).toHaveBeenCalledWith('t1', [FILE_1], {});
    expect(fileStorage.trash).toHaveBeenCalledWith([FILE_1], expect.any(Object));
    expect(press.syncResult).toHaveBeenCalledWith(
      {},
      'task',
      't1',
      'u1',
      expect.objectContaining({ text: 'Предыдущий живой', fileCount: 0 }),
    );
    expect(eventBus.emit).toHaveBeenCalledWith(
      {},
      TASK_EVENTS.RESULT_DELETED,
      expect.objectContaining({ taskId: 't1', resultId: RES_1, detachedFileIds: [FILE_1] }),
      expect.any(Object),
    );
    expect(out.resultsCount).toBe(1);
    expect(out.result?.id).toBe(RES_2);
  });

  it('чужому соисполнителю без canEdit запрещено редактировать или удалять чужой итог (403)', async () => {
    const { service, repo } = setup();
    const coexecutor = { id: 'co-1', displayName: 'Пётр', permissions: [] } as unknown as AuthUser;
    repo.findById.mockResolvedValueOnce(makeRow({ text: 'Чужой итог' }) as never);
    await expect(service.remove(coexecutor, 't1', RES_1)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('update отклоняет чужие attachmentIds и очищает legacy attachmentIds мигрированного итога при правке fileIds', async () => {
    const { service, repo, messages } = setup();
    // 1) Итог без messageIds не принимает attachmentIds (защита от обхода закрытой задачи и IDOR).
    repo.findById.mockResolvedValueOnce(makeRow() as never);
    await expect(
      service.update(USER, 't1', RES_1, { attachmentIds: [FILE_1] }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    // 2) Итог с messageIds отклоняет attachmentId, не принадлежащий этим сообщениям.
    repo.findById.mockResolvedValueOnce(makeRow({ messageIds: ['msg-1'] }) as never);
    messages.taskMessages.mockResolvedValueOnce([
      { messageId: 'msg-1', attachmentIds: ['att-valid'], attachmentCount: 1, excerpt: '' },
    ] as never);
    await expect(
      service.update(USER, 't1', RES_1, { attachmentIds: ['att-foreign'] }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });

    // 3) Мигрированный итог Bitrix24 (attachmentIds вместо fileIds) при очистке fileIds зануляет attachmentIds.
    repo.findById.mockResolvedValueOnce(
      makeRow({ text: 'Мигрированный', attachmentIds: [FILE_1] }) as never,
    );
    repo.update.mockResolvedValueOnce(
      makeRow({ text: 'Мигрированный', updatedAt: new Date() }) as never,
    );
    await service.update(USER, 't1', RES_1, { text: 'Мигрированный', fileIds: [] });
    expect(repo.update).toHaveBeenCalledWith({}, RES_1, {
      text: 'Мигрированный',
      fileIds: [],
      attachmentIds: [],
    });
  });

  it('закрытая задача запрещает удалять файлы из итога и удалять итог с файлами (TASK_CLOSED_ATTACHMENTS)', async () => {
    const { service, repo, query } = setup();
    query.visibleRow.mockResolvedValue({ ...TASK, systemState: 'closed', creatorId: 'u1' });
    repo.findById.mockResolvedValue(
      makeRow({ text: 'Итог закрытой задачи', fileIds: [FILE_1] }) as never,
    );

    await expect(service.update(USER, 't1', RES_1, { fileIds: [] })).rejects.toMatchObject({
      code: 'TASK_CLOSED_ATTACHMENTS',
    });
    await expect(service.remove(USER, 't1', RES_1)).rejects.toMatchObject({
      code: 'TASK_CLOSED_ATTACHMENTS',
    });

    // Мигрированный итог Bitrix24 (файлы в attachmentIds) нельзя очистить через { attachmentIds: [] } на закрытой задаче.
    repo.findById.mockResolvedValueOnce(
      makeRow({ text: 'Мигрированный закрытый', attachmentIds: [FILE_1] }) as never,
    );
    await expect(service.update(USER, 't1', RES_1, { attachmentIds: [] })).rejects.toMatchObject({
      code: 'TASK_CLOSED_ATTACHMENTS',
    });

    // Чат-итог на закрытой задаче запрещает менять attachmentIds (TASK_CLOSED_ATTACHMENTS).
    repo.findById.mockResolvedValueOnce(
      makeRow({ text: '', messageIds: ['msg-1'], attachmentIds: ['att-1'] }) as never,
    );
    await expect(service.update(USER, 't1', RES_1, { attachmentIds: [] })).rejects.toMatchObject({
      code: 'TASK_CLOSED_ATTACHMENTS',
    });

    // На открытой задаче мигрированный итог без messageIds отклоняет { attachmentIds: [] } с VALIDATION_FAILED.
    query.visibleRow.mockResolvedValueOnce(TASK);
    repo.findById.mockResolvedValueOnce(
      makeRow({ text: 'Мигрированный открытый', attachmentIds: [FILE_1] }) as never,
    );
    await expect(service.update(USER, 't1', RES_1, { attachmentIds: [] })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
  });

  it('update синхронизирует отметку сбора автора (findCurrentByAuthor), даже если последний общий итог — другого участника', async () => {
    const { service, repo, press } = setup();
    const authorARow = makeRow({ text: 'Итог А старый' });
    const updatedRow = { ...authorARow, text: 'Итог А новый', updatedAt: new Date() };
    repo.findById.mockResolvedValueOnce(authorARow as never);
    repo.update.mockResolvedValueOnce(updatedRow as never);
    repo.findCurrent.mockResolvedValueOnce(makeRow({ id: RES_2, authorId: 'u2' }) as never);
    repo.findCurrentByAuthor.mockResolvedValueOnce(updatedRow as never);

    await service.update(USER, 't1', RES_1, { text: 'Итог А новый' });

    expect(repo.findCurrentByAuthor).toHaveBeenCalledWith('t1', 'u1', {});
    expect(press.syncResult).toHaveBeenCalledWith(
      {},
      'task',
      't1',
      'u1',
      expect.objectContaining({ text: 'Итог А новый' }),
    );
  });
});
