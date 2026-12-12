import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { QueryClient } from '@tanstack/react-query';
import { CORRESPONDENCE_EVENTS, PROJECT_EVENTS } from '@nodus/contracts';

import { lettersKeys } from '../api/letters-keys.js';
import { projectsKeys } from '../api/projects-list.js';
import { createRealtimeInvalidator } from './socket-invalidation.js';

function makeQueryClient() {
  const invalidated: unknown[][] = [];
  const qc = {
    invalidateQueries: vi.fn(async ({ queryKey }: { queryKey: unknown[] }) => {
      invalidated.push(queryKey);
    }),
    cancelQueries: vi.fn(async () => void 0),
    removeQueries: vi.fn(),
    getQueryCache: () => ({
      findAll: () => [],
      find: () => ({ queryKey: [] }),
    }),
  } as unknown as QueryClient;
  return { qc, invalidated };
}

describe('Realtime-инвалидация писем и узлов проектов (#1454)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('correspondence.letter_assignments_updated и letter_updated обновляют активный журнал и карточку письма', async () => {
    const { qc, invalidated } = makeQueryClient();
    const invalidator = createRealtimeInvalidator(qc);

    for (const type of [
      CORRESPONDENCE_EVENTS.LETTER_ASSIGNMENTS_UPDATED,
      CORRESPONDENCE_EVENTS.LETTER_UPDATED,
      CORRESPONDENCE_EVENTS.LETTER_RELATIONS_CHANGED,
    ]) {
      invalidated.length = 0;
      invalidator.handle({
        id: `ev-${type}`,
        type,
        actorId: 'u-other',
        occurredAt: new Date().toISOString(),
        payload: { letterId: 'letter-1' },
      });
      invalidator.flush();
      await vi.runAllTimersAsync();

      expect(invalidated).toContainEqual(lettersKeys.lists());
      expect(invalidated).toContainEqual(lettersKeys.detail('letter-1'));
      expect(invalidated).toContainEqual(lettersKeys.assignments('letter-1'));
    }
  });

  it('project.node_created, node_moved и node_deleted обновляют дерево проекта по WS', async () => {
    const { qc, invalidated } = makeQueryClient();
    const invalidator = createRealtimeInvalidator(qc);

    for (const type of [
      PROJECT_EVENTS.NODE_CREATED,
      PROJECT_EVENTS.NODE_MOVED,
      PROJECT_EVENTS.NODE_DELETED,
    ]) {
      invalidated.length = 0;
      invalidator.handle({
        id: `ev-${type}`,
        type,
        actorId: 'u-other',
        occurredAt: new Date().toISOString(),
        payload: { projectId: 'proj-1', nodeId: 'node-1' },
      });
      invalidator.flush();
      await vi.runAllTimersAsync();

      expect(invalidated).toContainEqual(projectsKeys.structure('proj-1'));
      expect(invalidated).toContainEqual(projectsKeys.folders('proj-1'));
    }
  });
});
