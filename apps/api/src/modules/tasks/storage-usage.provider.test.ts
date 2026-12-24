import { describe, expect, it, vi } from 'vitest';

import type { TransactionClient } from '../../core/database/transaction-runner.js';
import type { ProjectReader } from '../projects/ports/project-reader.port.js';
import type {
  TaskAttachmentsRepository,
  TaskAttachmentWithTask,
} from './attachments/task-attachments.repository.js';
import { TasksStorageUsageContributor } from './storage-usage.provider.js';

const FILE_1 = '11111111-1111-4111-8111-111111111111';
const FILE_2 = '22222222-2222-4222-8222-222222222222';
const FILE_3 = '33333333-3333-4333-8333-333333333333';
const FILE_4 = '44444444-4444-4444-8444-444444444444';
const OPEN_PROJECT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SECRET_PROJECT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

/** Создаёт мок строки привязки вложения к задаче для тестов хранилища. */
function makeAttachmentRow(
  fileId: string,
  taskOver: Partial<TaskAttachmentWithTask['task']>,
): TaskAttachmentWithTask {
  return {
    id: `att-${fileId}`,
    taskId: taskOver.id ?? 'task-default',
    fileId,
    uploadedById: 'user-1',
    detachedAt: null,
    task: {
      id: 'task-default',
      number: 1,
      title: 'Задача',
      systemState: 'in_progress',
      confidential: false,
      projectId: null,
      creatorId: 'user-1',
      assigneeId: 'user-1',
      deletedAt: null,
      participants: [],
      ...taskOver,
    },
  };
}

describe('TasksStorageUsageContributor (#495)', () => {
  it('inspectFileIds с пустым списком возвращает пустую Map без запросов в БД', async () => {
    const findAllByFileIdsForStorage = vi.fn();
    const knowledgeStates = vi.fn();
    const contributor = new TasksStorageUsageContributor(
      { findAllByFileIdsForStorage } as unknown as TaskAttachmentsRepository,
      { knowledgeStates } as unknown as ProjectReader,
    );

    const res = await contributor.inspectFileIds([]);

    expect(res.size).toBe(0);
    expect(findAllByFileIdsForStorage).not.toHaveBeenCalled();
    expect(knowledgeStates).not.toHaveBeenCalled();
  });

  it('inspectFileIds вычисляет confidential, projectSecret, формат label и прокидывает tx', async () => {
    const rows: TaskAttachmentWithTask[] = [
      makeAttachmentRow(FILE_1, {
        id: 't1',
        number: 10,
        title: 'Открытая',
        projectId: OPEN_PROJECT,
      }),
      makeAttachmentRow(FILE_2, {
        id: 't2',
        number: 20,
        title: 'Секретный проект',
        projectId: SECRET_PROJECT,
      }),
      makeAttachmentRow(FILE_3, {
        id: 't3',
        number: 30,
        title: 'Личная',
        confidential: true,
        projectId: null,
      }),
      makeAttachmentRow(FILE_4, {
        id: 't4a',
        number: 40,
        title: 'Первая',
        confidential: false,
        projectId: null,
      }),
      makeAttachmentRow(FILE_4, {
        id: 't4b',
        number: 41,
        title: 'Вторая',
        confidential: true,
        projectId: null,
      }),
    ];
    const findAllByFileIdsForStorage = vi.fn(async () => rows);
    const knowledgeStates = vi.fn(
      async () =>
        new Map([
          [OPEN_PROJECT, { visibility: 'open' }],
          [SECRET_PROJECT, { visibility: 'secret' }],
        ]),
    );
    const contributor = new TasksStorageUsageContributor(
      { findAllByFileIdsForStorage } as unknown as TaskAttachmentsRepository,
      { knowledgeStates } as unknown as ProjectReader,
    );
    const tx = { tag: 'tx-1' } as unknown as TransactionClient;

    const res = await contributor.inspectFileIds([FILE_1, FILE_2, FILE_3, FILE_4], tx);

    expect(findAllByFileIdsForStorage).toHaveBeenCalledWith([FILE_1, FILE_2, FILE_3, FILE_4], tx);
    expect(knowledgeStates).toHaveBeenCalledWith([OPEN_PROJECT, SECRET_PROJECT], tx);
    expect(res.get(FILE_1)).toEqual({
      fileId: FILE_1,
      source: 'task',
      contextId: 't1',
      contextLabel: 'ПП-10 · Открытая',
      locked: false,
      confidential: false,
    });
    expect(res.get(FILE_2)?.confidential).toBe(true);
    expect(res.get(FILE_3)?.confidential).toBe(true);
    // Дубликат файла повышает флаг конфиденциальности, сохраняя первую подпись.
    expect(res.get(FILE_4)?.confidential).toBe(true);
    expect(res.get(FILE_4)?.contextLabel).toBe('ПП-40 · Первая');
  });

  it('inspectFileIds без ProjectReader работает fail-closed и считает проектную задачу конфиденциальной', async () => {
    const rows = [
      makeAttachmentRow(FILE_1, {
        id: 't1',
        number: 5,
        title: 'С проектом',
        projectId: SECRET_PROJECT,
      }),
    ];
    const contributor = new TasksStorageUsageContributor({
      findAllByFileIdsForStorage: vi.fn(async () => rows),
    } as unknown as TaskAttachmentsRepository);

    const res = await contributor.inspectFileIds([FILE_1]);

    expect(res.get(FILE_1)?.confidential).toBe(true);
  });

  it('collectAll возвращает массив свёрнутых записей и повышает confidential при дубликате', async () => {
    const collectAllForStorage = vi.fn(async () => [
      {
        fileId: FILE_1,
        task: {
          id: 't1',
          number: 1,
          title: 'Обычная',
          projectId: OPEN_PROJECT,
          confidential: false,
        },
      },
      {
        fileId: FILE_1,
        task: {
          id: 't2',
          number: 2,
          title: 'В секретном',
          projectId: SECRET_PROJECT,
          confidential: false,
        },
      },
      {
        fileId: FILE_2,
        task: { id: 't3', number: 3, title: 'Без проекта', projectId: null, confidential: false },
      },
    ]);
    const knowledgeStates = vi.fn(
      async () =>
        new Map([
          [OPEN_PROJECT, { visibility: 'open' }],
          [SECRET_PROJECT, { visibility: 'secret' }],
        ]),
    );
    const contributor = new TasksStorageUsageContributor(
      { collectAllForStorage } as unknown as TaskAttachmentsRepository,
      { knowledgeStates } as unknown as ProjectReader,
    );

    const list = await contributor.collectAll();

    expect(list).toEqual([
      {
        fileId: FILE_1,
        source: 'task',
        contextId: 't1',
        contextLabel: 'ПП-1 · Обычная',
        locked: false,
        confidential: true,
        privacyDomains: ['secret_project'],
      },
      {
        fileId: FILE_2,
        source: 'task',
        contextId: 't3',
        contextLabel: 'ПП-3 · Без проекта',
        locked: false,
        confidential: false,
      },
    ]);
  });

  it('collectAll для пустого списка вложений возвращает []', async () => {
    const contributor = new TasksStorageUsageContributor({
      collectAllForStorage: vi.fn(async () => []),
    } as unknown as TaskAttachmentsRepository);

    const list = await contributor.collectAll();

    expect(list).toEqual([]);
  });

  it('учитывает nonPublicTaskTypeIds из каталога: приватный тип даёт private_task и скрывает contextLabel (W3-25)', async () => {
    const PRIVATE_TYPE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const PUBLIC_TYPE = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const rows = [
      makeAttachmentRow(FILE_1, {
        id: 't-priv',
        number: 77,
        title: 'Секретная заявка',
        typeId: PRIVATE_TYPE,
        confidential: false,
        projectId: OPEN_PROJECT,
      }),
      makeAttachmentRow(FILE_2, {
        id: 't-pub',
        number: 78,
        title: 'Обычная задача',
        typeId: PUBLIC_TYPE,
        confidential: false,
        projectId: OPEN_PROJECT,
      }),
    ];
    const catalog = {
      nonPublicTaskTypeIds: vi.fn(async () => [PRIVATE_TYPE]),
    };
    const contributor = new TasksStorageUsageContributor(
      {
        findAllByFileIdsForStorage: vi.fn(async () => rows),
        collectAllForStorage: vi.fn(async () => rows),
      } as unknown as TaskAttachmentsRepository,
      {
        knowledgeStates: vi.fn(async () => new Map([[OPEN_PROJECT, { visibility: 'open' }]])),
      } as unknown as ProjectReader,
      catalog as never,
    );

    const map = await contributor.inspectFileIds([FILE_1, FILE_2]);
    expect(map.get(FILE_1)).toEqual({
      fileId: FILE_1,
      source: 'task',
      contextId: null,
      contextLabel: 'Задача',
      locked: false,
      confidential: true,
      privacyDomains: ['private_task'],
    });
    expect(map.get(FILE_2)).toEqual({
      fileId: FILE_2,
      source: 'task',
      contextId: 't-pub',
      contextLabel: 'ПП-78 · Обычная задача',
      locked: false,
      confidential: false,
    });

    const all = await contributor.collectAll();
    expect(all.find((r) => r.fileId === FILE_1)).toMatchObject({
      confidential: true,
      contextId: null,
      contextLabel: 'Задача',
      privacyDomains: ['private_task'],
    });
  });

  it('collectCleanupCandidates и runCleanup убирают брошенные непривязанные черновики scope=result старше 48ч и выставляют deletedContextOnly (#1848)', async () => {
    const findStaleUnclaimedResultAttachments = vi.fn(async () => [
      { id: 'att-orphan', taskId: 't1', fileId: FILE_1 },
    ]);
    const detachByIds = vi.fn(async () => 1);
    const findAllByFileIdsForStorage = vi.fn(async () => [
      {
        fileId: FILE_1,
        detachedAt: new Date('2026-12-24T12:00:00.000Z'),
        task: {
          id: 't1',
          number: 1,
          title: 'Задача',
          projectId: null,
          confidential: false,
          deletedAt: null,
        },
      },
    ]);
    const contributor = new TasksStorageUsageContributor({
      findStaleUnclaimedResultAttachments,
      detachByIds,
      findAllByFileIdsForStorage,
    } as unknown as TaskAttachmentsRepository);

    await expect(contributor.collectCleanupCandidates()).resolves.toEqual([
      { kind: 'unclaimed-and-exports', fileIds: [FILE_1] },
    ]);
    await expect(contributor.runCleanup('stale-avatars-and-previews')).resolves.toEqual({
      fileIds: [],
    });
    await expect(contributor.runCleanup('unclaimed-and-exports')).resolves.toEqual({
      fileIds: [FILE_1],
    });
    expect(detachByIds).toHaveBeenCalledWith(['att-orphan']);

    // После открепления `inspectFileIds` отдаёт `deletedContextOnly: true`, чтобы `StorageCleanupService.purgeSafeIds` удалил файл.
    const inspected = await contributor.inspectFileIds([FILE_1]);
    expect(inspected.get(FILE_1)?.deletedContextOnly).toBe(true);
  });
});
