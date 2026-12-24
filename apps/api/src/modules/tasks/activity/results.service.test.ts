import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import { ResultsService } from './results.service.js';
import type { ChatMessageSnapshot } from '../../chat/message-access.port.js';

/** Результат карточки: список (курсор), добавление с файлами, правка, удаление и отметка сбора (#965, #1848). */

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
const FILE_2 = '22222222-2222-4222-8222-222222222222';
const RES_1 = '33333333-3333-4333-8333-333333333333';
const RES_2 = '44444444-4444-4444-8444-444444444444';

function setup(projectRights?: { supplement: ReturnType<typeof vi.fn> }) {
  const repo = {
    listPage: vi.fn(async () => []),
    findCurrent: vi.fn(async () => null),
    countByTask: vi.fn(async () => 0),
    findById: vi.fn(async () => null),
    update: vi.fn(),
    softDelete: vi.fn(),
    findReferencedFileIds: vi.fn(async () => new Set<string>()),
  };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn({})) };
  const query = { visibleRow: vi.fn(async () => TASK) };
  const revisions = {
    create: vi.fn(async () => ({
      result: { id: RES_1, text: 'Итог', createdAt: new Date('2026-11-20T10:00:00Z') },
      fileCount: 2,
    })),
  };
  const profiles = {
    findRefs: vi.fn(async () => [{ id: 'u1', displayName: 'Иван', avatarUrl: null }]),
  };
  const messages = { taskMessages: vi.fn(async (): Promise<ChatMessageSnapshot[]> => []) };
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
    projectRights as never,
    attachments as never,
    fileReader as never,
    signedUrls as never,
    fileStorage as never,
    tasksRepo as never,
    eventBus as never,
  );
  return {
    service,
    repo,
    query,
    revisions,
    messages,
    press,
    attachments,
    fileStorage,
    tasksRepo,
    eventBus,
  };
}

describe('ResultsService: результат карточки и отметка сбора (#965, #1848)', () => {
  it('сохранённый результат обновляет отметку автора в открытом раунде', async () => {
    const { service, press } = setup();
    const result = await service.add(USER, 't1', { text: 'Итог', messageIds: [] });

    expect(result.text).toBe('Итог');
    expect(press.syncResult).toHaveBeenCalledWith(
      {},
      'task',
      't1',
      'u1',
      expect.objectContaining({
        text: 'Итог',
        fileCount: 2,
        minutes: null,
        date: null,
      }),
    );
  });

  it('без права писать результат — 403 и без синхронизации отметки', async () => {
    const { service, query, press } = setup();
    query.visibleRow.mockResolvedValueOnce({
      ...TASK,
      creatorId: 'someone',
      assigneeId: 'someone',
    } as never);
    const stranger = { id: 'u2', displayName: 'Пётр', permissions: [] } as unknown as AuthUser;

    await expect(
      service.add(stranger, 't1', { text: 'Итог', messageIds: [] }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(press.syncResult).not.toHaveBeenCalled();
  });

  it('руководитель проекта получает canCheck через TaskProjectRights.supplement (W3-14)', async () => {
    const projectRights = {
      supplement: vi.fn(async (roles: Set<string>) => {
        roles.add('creator');
        return roles;
      }),
    };
    const { service, query } = setup(projectRights);
    query.visibleRow.mockResolvedValueOnce({
      ...TASK,
      projectId: 'p1',
      creatorId: 'someone',
      assigneeId: 'someone',
    } as never);
    const manager = { id: 'pm', displayName: 'РП', permissions: [] } as unknown as AuthUser;

    const result = await service.add(manager, 't1', { text: 'Итог РП', messageIds: [] });

    expect(projectRights.supplement).toHaveBeenCalledWith(
      expect.any(Set),
      'pm',
      'p1',
      expect.anything(),
    );
    expect(result.text).toBe('Итог');
  });

  it('выбранные вложения уходят в ревизию и отметку; чужое — 404 (#965)', async () => {
    const { service, messages, revisions, press } = setup();
    const messageId = crypto.randomUUID();
    const attachmentId = crypto.randomUUID();
    messages.taskMessages.mockResolvedValueOnce([
      {
        messageId,
        conversationId: 'c1',
        conversationTitle: null,
        excerpt: '',
        attachmentCount: 13,
        attachmentIds: [attachmentId],
      },
    ]);

    await service.add(USER, 't1', {
      text: 'Итог',
      messageIds: [messageId],
      attachmentIds: [attachmentId],
    });

    expect(revisions.create).toHaveBeenCalledWith(
      {},
      'u1',
      TASK,
      { text: 'Итог', messageIds: [messageId], attachmentIds: [attachmentId], fileIds: [] },
      expect.any(Array),
      undefined,
    );
    expect(press.syncResult).toHaveBeenCalledWith(
      {},
      'task',
      't1',
      'u1',
      expect.objectContaining({ attachmentIds: [attachmentId] }),
    );

    messages.taskMessages.mockResolvedValueOnce([
      {
        messageId,
        conversationId: 'c1',
        conversationTitle: null,
        excerpt: '',
        attachmentCount: 13,
        attachmentIds: [attachmentId],
      },
    ]);
    await expect(
      service.add(USER, 't1', {
        text: 'Итог',
        messageIds: [messageId],
        attachmentIds: [crypto.randomUUID()],
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('list поддерживает курсорную пагинацию без потолка 50 и гидратирует прямые файлы (#1848)', async () => {
    const { service, repo } = setup();
    repo.listPage.mockResolvedValueOnce([
      {
        id: RES_1,
        text: 'Свежий итог',
        messageIds: [],
        attachmentIds: [],
        fileIds: [FILE_1],
        authorId: 'u1',
        createdAt: new Date('2026-12-24T12:00:00Z'),
        updatedAt: null,
      },
      {
        id: RES_2,
        text: 'Предыдущий',
        messageIds: [],
        attachmentIds: [],
        fileIds: [],
        authorId: 'u1',
        createdAt: new Date('2026-12-23T12:00:00Z'),
        updatedAt: null,
      },
    ] as never);

    const page = await service.list(USER, 't1', undefined, 1);

    expect(page.items).toHaveLength(1);
    expect(page.items[0]!.id).toBe(RES_1);
    expect(page.items[0]!.files).toHaveLength(1);
    expect(page.items[0]!.files[0]!.fileId).toBe(FILE_1);
    expect(page.items[0]!.canEdit).toBe(true);
    expect(page.nextCursor).toBeTruthy();
  });

  it('add проверяет принадлежность прямых fileIds задаче (IDOR -> 404) и передаёт filesMeta в чат', async () => {
    const { service, attachments, revisions } = setup();
    const res = await service.add(USER, 't1', { text: 'С файлом', fileIds: [FILE_1] });
    expect(res.files).toHaveLength(1);
    expect(revisions.create).toHaveBeenCalledWith(
      {},
      'u1',
      TASK,
      { text: 'С файлом', messageIds: [], attachmentIds: [], fileIds: [FILE_1] },
      [],
      expect.objectContaining({
        filesMeta: [{ fileId: FILE_1, name: 'doc.pdf', mime: 'application/pdf', size: 1024 }],
      }),
    );

    attachments.findLiveByTaskAndFileIds.mockResolvedValueOnce([]);
    await expect(
      service.add(USER, 't1', { text: 'Чужой файл', fileIds: [FILE_2] }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
