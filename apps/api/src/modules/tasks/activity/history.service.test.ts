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
});
