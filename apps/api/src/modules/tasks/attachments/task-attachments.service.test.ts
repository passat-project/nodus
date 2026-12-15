import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, TASK_ATTACHMENT_LIMITS, TASK_EVENTS, type AuthUser } from '@nodus/contracts';

import { TaskAttachmentsService } from './task-attachments.service.js';

const CREATOR_ID = '11111111-1111-4111-8111-111111111111';
const ASSIGNEE_ID = '22222222-2222-4222-8222-222222222222';
const COEXEC_ID = '33333333-3333-4333-8333-333333333333';
const OBSERVER_ID = '44444444-4444-4444-8444-444444444444';
const TASK_ID = '55555555-5555-4555-8555-555555555555';
const ATT_ID = '66666666-6666-4666-8666-666666666666';
const FILE_ID = '77777777-7777-4777-8777-777777777777';

const makeUser = (id: string, permissions: string[] = []): AuthUser => ({
  id,
  email: `${id}@local`,
  displayName: 'User',
  permissions,
  avatarUrl: null,
  departmentId: null,
  companyTimezone: 'Europe/Minsk',
});

const makeTaskRow = (over: Partial<Record<string, unknown>> = {}) => ({
  id: TASK_ID,
  number: 42,
  title: 'Тестовая задача',
  systemState: 'in_progress',
  confidential: false,
  projectId: null,
  creatorId: CREATOR_ID,
  assigneeId: ASSIGNEE_ID,
  deletedAt: null,
  createdAt: new Date(),
  participants: [
    { userId: COEXEC_ID, role: 'coexecutor' },
    { userId: OBSERVER_ID, role: 'observer' },
  ],
  ...over,
});

function makeService(overrides: Partial<Record<string, unknown>> = {}) {
  const taskRow = (overrides.taskRow ?? makeTaskRow()) as ReturnType<typeof makeTaskRow>;
  const attachments = {
    countByTask: vi.fn(async () => 0),
    nextSortOrder: vi.fn(async () => 0),
    create: vi.fn(async (data: { taskId: string; fileId: string; uploadedById: string }) => ({
      id: ATT_ID,
      ...data,
      sortOrder: 0,
      createdAt: new Date('2026-12-15T10:00:00.000Z'),
    })),
    findById: vi.fn(async () => ({
      id: ATT_ID,
      taskId: TASK_ID,
      fileId: FILE_ID,
      uploadedById: COEXEC_ID,
      sortOrder: 0,
      createdAt: new Date(),
    })),
    detachById: vi.fn(async () => 1),
    ...(overrides.attachments as object | undefined),
  };
  const tasksRepo = {
    lock: vi.fn(async () => undefined),
    findPressRecord: vi.fn(async () => taskRow),
    ...(overrides.tasksRepo as object | undefined),
  };
  const tasksQuery = {
    visibleRow: vi.fn(async () => taskRow),
    ...(overrides.tasksQuery as object | undefined),
  };
  const txRunner = {
    run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
  };
  const eventBus = {
    emit: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
  };
  const signedUrls = {
    fileContentUrl: vi.fn((id: string) => `/signed/${id}`),
    fileDerivativeUrl: vi.fn((id: string) => `/signed/${id}/pdf`),
  };
  const fileStorage = {
    save: vi.fn(async () => ({ fileId: FILE_ID })),
    remove: vi.fn(async () => undefined),
    trash: vi.fn(
      async (
        ids: string[],
        opts: { beforeMutate?: (tx: unknown, locked: string[]) => Promise<void> },
      ) => {
        if (opts.beforeMutate) await opts.beforeMutate({}, ids);
        return { affectedCount: ids.length, freedBytes: 100, affectedIds: ids };
      },
    ),
    ...(overrides.fileStorage as object | undefined),
  };
  const fileReader = {
    refs: vi.fn(async () => [{ id: FILE_ID, name: 'План.pdf', mime: 'application/pdf', size: 10 }]),
    ...(overrides.fileReader as object | undefined),
  };
  const userProfiles = {
    findRefs: vi.fn(async () => [
      { id: CREATOR_ID, displayName: 'Автор', avatarUrl: null, status: 'active' as const },
    ]),
  };

  const service = new TaskAttachmentsService(
    attachments as never,
    tasksRepo as never,
    tasksQuery as never,
    txRunner as never,
    eventBus as never,
    signedUrls as never,
    fileStorage as never,
    fileReader as never,
    userProfiles as never,
  );
  return { service, attachments, tasksRepo, eventBus, fileStorage };
}

describe('TaskAttachmentsService (#495)', () => {
  it('отклоняет файл >200 МБ кодом 413 TASK_ATTACHMENT_TOO_LARGE до S3', async () => {
    const { service, fileStorage } = makeService();
    await expect(
      service.upload(makeUser(CREATOR_ID), TASK_ID, {
        source: 'card',
        file: {
          name: 'big.bin',
          mime: 'application/octet-stream',
          size: TASK_ATTACHMENT_LIMITS.maxFileBytes + 1,
          path: __filename,
        },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.TASK_ATTACHMENT_TOO_LARGE, httpStatus: 413 });
    expect(fileStorage.save).not.toHaveBeenCalled();
  });

  it('наблюдатель получает 403 на загрузку; закрытая задача → 409 TASK_CLOSED_ATTACHMENTS', async () => {
    const { service } = makeService();
    await expect(
      service.upload(makeUser(OBSERVER_ID), TASK_ID, {
        source: 'card',
        file: { name: 'a.txt', mime: 'text/plain', size: 1, path: __filename },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    const closed = makeService({ taskRow: makeTaskRow({ systemState: 'closed' }) });
    await expect(
      closed.service.upload(makeUser(CREATOR_ID), TASK_ID, {
        source: 'card',
        file: { name: 'a.txt', mime: 'text/plain', size: 1, path: __filename },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.TASK_CLOSED_ATTACHMENTS });
  });

  it('21-й файл откатывает сохранённый файл в S3 через fileStorage.remove (I-TF6)', async () => {
    const { service, fileStorage } = makeService({
      attachments: { countByTask: vi.fn(async () => TASK_ATTACHMENT_LIMITS.maxFiles) },
    });
    await expect(
      service.upload(makeUser(CREATOR_ID), TASK_ID, {
        source: 'card',
        file: { name: '21.txt', mime: 'text/plain', size: 5, path: __filename },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.TASK_ATTACHMENT_LIMIT });
    expect(fileStorage.remove).toHaveBeenCalledWith([FILE_ID]);
  });

  it('source=create ставит silent только автору в пределах 5 минут (Review Focus #2)', async () => {
    const oldTask = makeTaskRow({ createdAt: new Date(Date.now() - 10 * 60 * 1000) });
    const old = makeService({ taskRow: oldTask });
    await old.service.upload(makeUser(CREATOR_ID), TASK_ID, {
      source: 'create',
      file: { name: 'a.txt', mime: 'text/plain', size: 5, path: __filename },
    });
    const oldAdded = old.eventBus.emit.mock.calls.find(
      (c) => c[1] === TASK_EVENTS.ATTACHMENT_ADDED,
    );
    expect(oldAdded?.[2]).not.toMatchObject({ silent: true });

    const byCoexec = makeService();
    await byCoexec.service.upload(makeUser(COEXEC_ID), TASK_ID, {
      source: 'create',
      file: { name: 'a.txt', mime: 'text/plain', size: 5, path: __filename },
    });
    const coexecAdded = byCoexec.eventBus.emit.mock.calls.find(
      (c) => c[1] === TASK_EVENTS.ATTACHMENT_ADDED,
    );
    expect(coexecAdded?.[2]).not.toMatchObject({ silent: true });

    const freshByCreator = makeService();
    await freshByCreator.service.upload(makeUser(CREATOR_ID), TASK_ID, {
      source: 'create',
      file: { name: 'a.txt', mime: 'text/plain', size: 5, path: __filename },
    });
    const freshAdded = freshByCreator.eventBus.emit.mock.calls.find(
      (c) => c[1] === TASK_EVENTS.ATTACHMENT_ADDED,
    );
    expect(freshAdded?.[2]).toMatchObject({ silent: true });
  });

  it('соисполнитель удаляет своё, чужое → 403; fallback-tx на закрытой задаче → 409 (Review Focus #7)', async () => {
    // Чужой файл (загрузил постановщик), пытается удалить соисполнитель → 403.
    const foreign = makeService({
      attachments: {
        findById: vi.fn(async () => ({
          id: ATT_ID,
          taskId: TASK_ID,
          fileId: FILE_ID,
          uploadedById: CREATOR_ID,
        })),
      },
    });
    await expect(
      foreign.service.remove(makeUser(COEXEC_ID), TASK_ID, ATT_ID),
    ).rejects.toMatchObject({ code: ErrorCode.FORBIDDEN });

    // Fallback-ветка (affectedIds = [], beforeMutate не вызвался) на закрытой задаче → 409!
    const fallbackClosed = makeService({
      taskRow: makeTaskRow({ systemState: 'closed' }),
      fileStorage: {
        trash: vi.fn(async () => ({ affectedCount: 0, freedBytes: 0, affectedIds: [] })),
      },
    });
    await expect(
      fallbackClosed.service.remove(makeUser(CREATOR_ID), TASK_ID, ATT_ID),
    ).rejects.toMatchObject({ code: ErrorCode.TASK_CLOSED_ATTACHMENTS });
    expect(fallbackClosed.tasksRepo.lock).toHaveBeenCalled();
  });

  it('TOCTOU: переведённая в confidential задача для не-участника с task.manage_any отклоняется 404 под FOR UPDATE', async () => {
    const outsiderAdmin = makeUser('99999999-9999-4999-8999-999999999999', ['task.manage_any']);
    const openRow = makeTaskRow({ confidential: false });
    const secretRow = makeTaskRow({ confidential: true });
    const { service, fileStorage } = makeService({
      tasksQuery: { visibleRow: vi.fn(async () => openRow) },
      tasksRepo: {
        lock: vi.fn(async () => undefined),
        findPressRecord: vi.fn(async () => secretRow),
      },
    });
    await expect(
      service.upload(outsiderAdmin, TASK_ID, {
        source: 'card',
        file: { name: 'a.txt', mime: 'text/plain', size: 5, path: __filename },
      }),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    expect(fileStorage.remove).toHaveBeenCalledWith([FILE_ID]);
  });
});
