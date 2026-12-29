import { describe, expect, it } from 'vitest';

import type { Viewer } from '../access/task-visibility.js';
import { taskModeWhere, taskStagesWhere } from './task-mode-where.js';

/** Unit-тесты среза режимов экрана «Задачи» (#438). */
describe('taskModeWhere (#438)', () => {
  const viewer: Viewer = {
    id: 'u-1',
    permissions: [],
    subordinateIds: [],
    visibleProjectIds: [],
    hiddenProjectIds: [],
    deciderTaskIds: [],
    pressTaskIds: [],
  };

  it('all_mine без узкой роли объединяет моё участие с видимыми задачами из task_action_holders', () => {
    const parts = taskModeWhere(viewer, 'u-1', { mode: 'all_mine', scope: 'mine' });
    expect(parts).toHaveLength(1);
    const root = parts[0] as { OR?: unknown[] };
    expect(Array.isArray(root.OR)).toBe(true);
    expect(root.OR).toHaveLength(2);
    expect(JSON.stringify(root.OR![1])).toContain('actionHolders');
  });

  it('all_mine с уточнением роли (assignee) использует строгое scope=mine без широкого OR', () => {
    const parts = taskModeWhere(viewer, 'u-1', {
      mode: 'all_mine',
      role: 'assignee',
      scope: 'mine',
    });
    expect(parts).toHaveLength(1);
    expect(JSON.stringify(parts[0])).not.toContain('actionHolders');
  });

  it('my_actions требует и видимость all, и запись в task_action_holders', () => {
    const parts = taskModeWhere(viewer, 'u-1', { mode: 'my_actions', scope: 'mine' });
    expect(parts).toHaveLength(2);
    expect(parts[1]).toEqual({ actionHolders: { some: { userId: 'u-1' } } });
  });

  it('my_overdue строит 1:1 условие со счётчиком counters.overdue (без наблюдателей и чужих задач, #1511)', () => {
    const now = new Date('2026-12-15T00:00:00Z');
    const parts = taskModeWhere(viewer, 'u-1', { mode: 'my_overdue', scope: 'mine' }, now);
    expect(parts).toHaveLength(2);
    expect(parts[1]).toEqual({
      systemState: { in: ['backlog', 'active', 'paused'] },
      deadline: { lt: now },
      OR: [
        { assigneeId: 'u-1' },
        { creatorId: 'u-1' },
        { participants: { some: { userId: 'u-1', role: 'coexecutor' } } },
        { actionHolders: { some: { userId: 'u-1' } } },
      ],
    });
  });

  it('taskStagesWhere отсекает скрытый закрытый projectId через { id: { in: [] } } (#1794)', () => {
    const now = new Date('2026-12-23T12:00:00Z');
    const hiddenViewer: Viewer = { ...viewer, hiddenProjectIds: ['p-secret'] };
    const whereHidden = taskStagesWhere(
      hiddenViewer,
      'u-1',
      { scope: 'all', projectId: 'p-secret' },
      now,
    );
    expect(whereHidden.AND).toContainEqual({ id: { in: [] } });

    const whereOpen = taskStagesWhere(
      hiddenViewer,
      'u-1',
      { scope: 'all', projectId: 'p-open' },
      now,
    );
    expect(whereOpen.AND).toContainEqual({ projectId: 'p-open' });
  });

  it('mode=my_unread отбирает незакрытые задачи строго по unreadTaskIds (пусто → { in: [] }, #2028)', () => {
    const now = new Date('2026-12-23T12:00:00Z');
    const empty = taskStagesWhere(viewer, 'u-1', { scope: 'mine', mode: 'my_unread' }, now, []);
    expect(empty.AND).toContainEqual({ systemState: { not: 'closed' }, id: { in: [] } });

    const filled = taskStagesWhere(viewer, 'u-1', { scope: 'mine', mode: 'my_unread' }, now, [
      't-1',
      't-2',
    ]);
    expect(filled.AND).toContainEqual({
      systemState: { not: 'closed' },
      id: { in: ['t-1', 't-2'] },
    });
  });
});
