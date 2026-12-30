import { describe, expect, it, vi } from 'vitest';
import { Permission, type AuthUser } from '@nodus/contracts';

import type { Viewer } from '../access/task-visibility.js';
import type { TimeEntriesRepository } from './time-entries.repository.js';
import { buildTimeEntriesSummary } from './time-summary.helper.js';

const ME = '11111111-1111-4111-8111-111111111111';
const SUBORDINATE = '22222222-2222-4222-8222-222222222222';
const STRANGER = '33333333-3333-4333-8333-333333333333';
const PROJECT_ID = '44444444-4444-4444-8444-444444444444';
const TASK_ID = '55555555-5555-4555-8555-555555555555';

function makeUser(permissions: string[] = []): AuthUser {
  return {
    id: ME,
    email: 'me@test.local',
    displayName: 'Иванов Иван',
    permissions,
    modules: ['tasks', 'projects'],
  } as unknown as AuthUser;
}

function makeViewer(overrides: Partial<Viewer> = {}): Viewer {
  return {
    id: ME,
    permissions: [],
    subordinateIds: [SUBORDINATE],
    visibleProjectIds: [PROJECT_ID],
    hiddenProjectIds: [],
    ...overrides,
  };
}

/** Unit-тесты сводки трудозатрат сотрудника за период (`GET /tasks/time-entries/summary`, #1855). */
describe('buildTimeEntriesSummary (#1855)', () => {
  it('возвращает свои трудозатраты и подставляет названия видимых проектов', async () => {
    const repo = {
      summarizeVisibleByUser: vi.fn().mockResolvedValue({
        totalMinutes: 185,
        totalEntries: 3,
        tasksCount: 1,
        byTask: [
          {
            taskId: TASK_ID,
            number: 42,
            title: 'Раздел КР',
            projectId: PROJECT_ID,
            projectName: null,
            minutes: 185,
            entriesCount: 3,
          },
        ],
      }),
    } as unknown as TimeEntriesRepository;
    const projects = {
      refsFor: vi.fn().mockResolvedValue([{ id: PROJECT_ID, name: 'Объект Северный' }]),
    };

    const result = await buildTimeEntriesSummary(
      makeUser(),
      makeViewer(),
      { from: '2026-12-01', to: '2026-12-31', limit: 20 },
      repo,
      projects as never,
    );

    expect(result.userId).toBe(ME);
    expect(result.totalMinutes).toBe(185);
    expect(result.byTask[0]?.projectName).toBe('Объект Северный');
  });

  it('разрешает руководителю читать сводку подчинённого, но запрещает чужого сотрудника (403)', async () => {
    const repo = {
      summarizeVisibleByUser: vi.fn().mockResolvedValue({
        totalMinutes: 60,
        totalEntries: 1,
        tasksCount: 1,
        byTask: [],
      }),
    } as unknown as TimeEntriesRepository;

    const sub = await buildTimeEntriesSummary(
      makeUser(),
      makeViewer(),
      { from: '2026-12-01', to: '2026-12-31', userId: SUBORDINATE, limit: 10 },
      repo,
    );
    expect(sub.userId).toBe(SUBORDINATE);

    await expect(
      buildTimeEntriesSummary(
        makeUser(),
        makeViewer(),
        { from: '2026-12-01', to: '2026-12-31', userId: STRANGER, limit: 10 },
        repo,
      ),
    ).rejects.toThrow('Нет доступа к трудозатратам другого сотрудника');
  });

  it('разрешает читать чужую сводку при праве task.view_all', async () => {
    const repo = {
      summarizeVisibleByUser: vi.fn().mockResolvedValue({
        totalMinutes: 0,
        totalEntries: 0,
        tasksCount: 0,
        byTask: [],
      }),
    } as unknown as TimeEntriesRepository;

    const res = await buildTimeEntriesSummary(
      makeUser([Permission.TASK_VIEW_ALL]),
      makeViewer({ permissions: [Permission.TASK_VIEW_ALL], subordinateIds: [] }),
      { from: '2026-12-01', to: '2026-12-31', userId: STRANGER, limit: 10 },
      repo,
    );
    expect(res.userId).toBe(STRANGER);
  });
});
