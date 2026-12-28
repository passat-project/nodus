import { describe, expect, it, vi } from 'vitest';
import type { AuthUser } from '@nodus/contracts';

import { HistoryService } from './history.service.js';

const USER: AuthUser = { id: 'u-1', email: 'u@n.by', displayName: 'Иван', permissions: [] };

describe('HistoryService — очистка служебных полей адресации (#1452)', () => {
  it('вырезает parentAudience и previousParentAudience (вместе с audience/deciderIds) из истории задачи', async () => {
    const query = { visibleRow: vi.fn(async () => ({ id: 't-1' })) };
    const repo = {
      pageTaskEvents: vi.fn(async () => [
        {
          id: 'ev-1',
          seq: 10n,
          type: 'task.updated',
          actorId: 'u-1',
          payload: {
            taskId: 't-1',
            fields: ['parentId'],
            audience: ['u-1'],
            parentAudience: ['u-parent-secret'],
            previousParentAudience: ['u-old-parent'],
            deciderIds: ['u-decider'],
            roleActionUserIds: ['u-role'],
            participantIds: ['u-part'],
            nodeId: 'n-secret-new',
            previousNodeId: 'n-secret-old',
          },
          createdAt: new Date('2026-12-12T10:00:00Z'),
        },
      ]),
    };
    const profiles = {
      findRefs: vi.fn(async () => [{ id: 'u-1', displayName: 'Иван', avatarUrl: null }]),
    };

    const service = new HistoryService(repo as never, query as never, profiles as never);
    const result = await service.list(USER, 't-1', undefined, 20);
    expect(result.items).toHaveLength(1);
    const payload = result.items[0]!.payload;
    expect(payload).toEqual({ taskId: 't-1', fields: ['parentId'] });
    expect(payload).not.toHaveProperty('parentAudience');
    expect(payload).not.toHaveProperty('previousParentAudience');
    expect(payload).not.toHaveProperty('nodeId');
    expect(payload).not.toHaveProperty('previousNodeId');
  });

  it('обогащает видимые parentId/relatedTaskId, скрывает связи с невидимыми и чистит parentId на всех типах (#1965)', async () => {
    const query = {
      visibleRow: vi.fn(async () => ({ id: 't-1' })),
      visibleTaskRefs: vi.fn(
        async () =>
          new Map([
            ['t-parent-visible', { id: 't-parent-visible', number: 15, title: 'Родитель' }],
            ['t-rel-visible', { id: 't-rel-visible', number: 20, title: 'Видимая связь' }],
          ]),
      ),
    };
    const repo = {
      pageTaskEvents: vi.fn(async () => [
        {
          id: 'ev-parent',
          seq: 14n,
          type: 'task.updated',
          actorId: 'u-1',
          payload: {
            taskId: 't-1',
            fields: ['parentId'],
            parentId: 't-parent-visible',
            previousParentId: 't-parent-secret',
          },
          createdAt: new Date('2026-12-28T10:00:00Z'),
        },
        {
          id: 'ev-rel-secret',
          seq: 13n,
          type: 'task.relation_changed',
          actorId: 'u-1',
          payload: {
            taskId: 't-1',
            action: 'added',
            kind: 'relates',
            relatedTaskId: 't-rel-secret',
            relatedTaskNumber: 99,
          },
          createdAt: new Date('2026-12-28T09:55:00Z'),
        },
        {
          id: 'ev-rel-visible',
          seq: 12n,
          type: 'task.relation_changed',
          actorId: 'u-1',
          payload: {
            taskId: 't-1',
            action: 'added',
            kind: 'relates',
            relatedTaskId: 't-rel-visible',
            relatedTaskNumber: 20,
          },
          createdAt: new Date('2026-12-28T09:50:00Z'),
        },
        {
          id: 'ev-created',
          seq: 11n,
          type: 'task.created',
          actorId: 'u-1',
          payload: {
            taskId: 't-1',
            parentId: 't-parent-secret',
          },
          createdAt: new Date('2026-12-28T09:40:00Z'),
        },
        {
          id: 'ev-rel-legacy',
          seq: 10n,
          type: 'task.relation_changed',
          actorId: 'u-1',
          payload: {
            taskId: 't-1',
            relatedTaskNumber: 77,
          },
          createdAt: new Date('2026-12-28T09:30:00Z'),
        },
      ]),
    };
    const profiles = {
      findRefs: vi.fn(async () => [{ id: 'u-1', displayName: 'Иван', avatarUrl: null }]),
    };

    const service = new HistoryService(repo as never, query as never, profiles as never);
    const result = await service.list(USER, 't-1', undefined, 20);
    // Скрытая связь (`ev-rel-secret`) полностью исключена из выдачи.
    expect(result.items.map((i) => i.id)).toEqual([
      'ev-parent',
      'ev-rel-visible',
      'ev-created',
      'ev-rel-legacy',
    ]);
    expect(result.items[0]!.payload).toMatchObject({
      parentId: 't-parent-visible',
      parentRef: { id: 't-parent-visible', number: 15, title: 'Родитель' },
    });
    expect(result.items[0]!.payload).not.toHaveProperty('previousParentId');
    expect(result.items[0]!.payload).not.toHaveProperty('previousParentRef');
    expect(result.items[1]!.payload).toMatchObject({
      relatedTaskId: 't-rel-visible',
      relatedTaskRef: { id: 't-rel-visible', number: 20, title: 'Видимая связь' },
    });
    expect(result.items[2]!.payload).not.toHaveProperty('parentId');
    expect(result.items[3]!.payload).not.toHaveProperty('relatedTaskNumber');
  });
});
