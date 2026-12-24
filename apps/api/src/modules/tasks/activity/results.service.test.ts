import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import { ResultsService } from './results.service.js';
import type { ChatMessageSnapshot } from '../../chat/message-access.port.js';

/** Результат из карточки — тот же результат участника для сбора (#965). */

const TASK = {
  id: 't1',
  number: 1,
  creatorId: 'creator',
  assigneeId: 'u1',
  participants: [],
};

const USER = { id: 'u1', displayName: 'Иван', permissions: [] } as unknown as AuthUser;

function setup(projectRights?: { supplement: ReturnType<typeof vi.fn> }) {
  const repo = { listRecent: vi.fn(), findCurrent: vi.fn() };
  const txRunner = { run: vi.fn(async (fn: (tx: unknown) => unknown) => fn({})) };
  const query = { visibleRow: vi.fn(async () => TASK) };
  const revisions = {
    create: vi.fn(async () => ({
      result: { id: 'r1', text: 'Итог', createdAt: new Date('2026-11-20T10:00:00Z') },
      fileCount: 2,
    })),
  };
  const profiles = {
    findRefs: vi.fn(async () => [{ id: 'u1', displayName: 'Иван', avatarUrl: null }]),
  };
  const messages = { taskMessages: vi.fn(async (): Promise<ChatMessageSnapshot[]> => []) };
  const press = { syncResult: vi.fn(async () => void 0) };
  const service = new ResultsService(
    repo as never,
    txRunner as never,
    query as never,
    revisions as never,
    profiles as never,
    messages as never,
    press as never,
    projectRights as never,
  );
  return { service, query, revisions, messages, press };
}

describe('ResultsService: результат карточки и отметка сбора (#965)', () => {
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

    expect(projectRights.supplement).toHaveBeenCalledWith(expect.any(Set), 'pm', 'p1');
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
      { text: 'Итог', messageIds: [messageId], attachmentIds: [attachmentId] },
      expect.any(Array),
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
});
