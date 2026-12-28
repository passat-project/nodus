import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { TaskFormApplier } from './task-form.applier.js';

const TX = { tx: true } as never;
const FILE_1 = '11111111-1111-4111-8111-111111111111';
const FILE_2 = '22222222-2222-4222-8222-222222222222';
const FILE_FOREIGN = '99999999-9999-4999-8999-999999999999';

const TASK = {
  id: 't1',
  number: 7,
  creatorId: 'alice',
  assigneeId: 'bob',
  projectId: null,
  systemState: 'active',
  description: 'Старое',
  deadline: null,
  plannedMinutes: null,
  participants: [],
};

/** Unit-тесты сохранения и наследования прямых `fileIds` результата в окне перехода (#1916, W1-02-1). */
describe('TaskFormApplier — прямые fileIds результата (#1916)', () => {
  function setup(opts?: { previousFileIds?: string[]; liveFileIds?: string[] }) {
    const tasks = {
      findWithParticipants: vi.fn(async () => ({ ...TASK })),
      updateFields: vi.fn(async () => undefined),
    };
    const writer = { apply: vi.fn(async () => ({ customFieldChanges: [] })) };
    const formulas = { recalcOwnAfterValuesChange: vi.fn(async () => undefined) };
    const time = { addManualInTx: vi.fn(async () => ({ id: 'entry-1' })) };
    const revisions = {
      create: vi.fn(
        async (_tx: unknown, _actorId: string, _task: unknown, data: { fileIds?: string[] }) => ({
          result: { id: 'res-new', text: 'итог', createdAt: new Date() },
          fileCount: (data.fileIds ?? []).length,
        }),
      ),
    };
    const messages = { taskMessages: vi.fn(async () => []) };
    const resultsRepo = {
      findCurrent: vi.fn(async () =>
        opts?.previousFileIds
          ? {
              id: 'res-prev',
              text: 'Старый текст',
              messageIds: [],
              attachmentIds: [],
              fileIds: opts.previousFileIds,
            }
          : null,
      ),
    };
    const liveSet = new Set(opts?.liveFileIds ?? [FILE_1, FILE_2]);
    const attachments = {
      findLiveByTaskAndFileIds: vi.fn(async (_taskId: string, ids: readonly string[]) =>
        ids.filter((id) => liveSet.has(id)).map((fileId) => ({ id: `att-${fileId}`, fileId })),
      ),
    };
    const fileReader = {
      refs: vi.fn(async (ids: readonly string[]) =>
        ids.map((id) => ({ id, name: `${id}.pdf`, mime: 'application/pdf', size: 1024 })),
      ),
    };

    const applier = new TaskFormApplier(
      tasks as never,
      writer as never,
      formulas as never,
      time as never,
      revisions as never,
      messages as never,
      { assertMembersAllowed: vi.fn() } as never,
      { lockedFieldIds: vi.fn(async () => new Set<string>()) } as never,
      { emit: vi.fn(async () => undefined) } as never,
      { syncRemoved: vi.fn(), syncAdded: vi.fn() } as never,
      undefined,
      undefined,
      undefined,
      undefined,
      resultsRepo as never,
      attachments as never,
      fileReader as never,
    );

    return { applier, revisions, attachments, resultsRepo };
  }

  it('сохраняет явно переданные fileIds и метаданные файлов в новой ревизии итога', async () => {
    const { applier, revisions } = setup({ liveFileIds: [FILE_1, FILE_2] });

    const applied = await applier.apply(
      TX,
      't1',
      { id: 'bob', permissions: [] },
      {
        result: { text: 'Дописал текст', messageIds: [], fileIds: [FILE_1, FILE_2] },
      },
    );

    expect(revisions.create).toHaveBeenCalledWith(
      TX,
      'bob',
      expect.objectContaining({ id: 't1' }),
      { text: 'Дописал текст', messageIds: [], attachmentIds: [], fileIds: [FILE_1, FILE_2] },
      [],
      expect.objectContaining({
        fromTransition: true,
        filesMeta: [
          { fileId: FILE_1, name: `${FILE_1}.pdf`, mime: 'application/pdf', size: 1024 },
          { fileId: FILE_2, name: `${FILE_2}.pdf`, mime: 'application/pdf', size: 1024 },
        ],
      }),
    );
    expect(applied.result).toEqual({ resultId: 'res-new', fileCount: 2, messageCount: 0 });
  });

  it('отклоняет чужой или удалённый fileId ошибкой 404 (защита от IDOR)', async () => {
    const { applier, revisions } = setup({ liveFileIds: [FILE_1] });

    await expect(
      applier.apply(
        TX,
        't1',
        { id: 'bob', permissions: [] },
        {
          result: { text: 'Текст', messageIds: [], fileIds: [FILE_1, FILE_FOREIGN] },
        },
      ),
    ).rejects.toMatchObject({ code: ErrorCode.NOT_FOUND });
    expect(revisions.create).not.toHaveBeenCalled();
  });

  it('наследует живые file_ids предыдущего актуального итога, если fileIds не передан (undefined)', async () => {
    const { applier, revisions } = setup({
      previousFileIds: [FILE_1, FILE_2],
      liveFileIds: [FILE_1],
    });

    const applied = await applier.apply(
      TX,
      't1',
      { id: 'bob', permissions: [] },
      {
        result: { text: 'Только обновил текст', messageIds: [] },
      },
    );

    expect(revisions.create).toHaveBeenCalledWith(
      TX,
      'bob',
      expect.objectContaining({ id: 't1' }),
      { text: 'Только обновил текст', messageIds: [], attachmentIds: [], fileIds: [FILE_1] },
      [],
      expect.objectContaining({ fromTransition: true }),
    );
    expect(applied.result?.fileCount).toBe(1);
  });

  it('не наследует старые файлы, если клиент явно передал fileIds: []', async () => {
    const { applier, revisions, resultsRepo } = setup({
      previousFileIds: [FILE_1],
      liveFileIds: [FILE_1],
    });

    const applied = await applier.apply(
      TX,
      't1',
      { id: 'bob', permissions: [] },
      {
        result: { text: 'Удалил все файлы', messageIds: [], fileIds: [] },
      },
    );

    expect(resultsRepo.findCurrent).not.toHaveBeenCalled();
    expect(revisions.create).toHaveBeenCalledWith(
      TX,
      'bob',
      expect.objectContaining({ id: 't1' }),
      { text: 'Удалил все файлы', messageIds: [], attachmentIds: [] },
      [],
      { fromTransition: true },
    );
    expect(applied.result?.fileCount).toBe(0);
  });
});
