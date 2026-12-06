import { describe, expect, it } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import type { Viewer } from '../access/task-visibility.js';
import { assertStageReadOnlyFields } from './task-field-locks.guard.js';
import { taskStagesWhere } from './task-mode-where.js';

describe('assertStageReadOnlyFields (#557) и taskStagesWhere (#438)', () => {
  it('блокирует правку поля из readOnlyFields стадии с 422 STAGE_FIELD_READ_ONLY', () => {
    const fieldKey = 'cf.55700000-0000-4000-8000-000000000001';
    const current = {
      title: 'Комплект',
      description: '',
      deadline: null,
      priority: 'normal' as const,
      assigneeId: 'u1',
      plannedMinutes: null,
      projectId: null,
      nodeId: null,
      customFields: { '55700000-0000-4000-8000-000000000001': '\\\\srv\\a.pdf' },
    };

    // Без изменения запрещённого поля — проходит.
    expect(() =>
      assertStageReadOnlyFields([fieldKey], current, { title: 'Новое имя' }),
    ).not.toThrow();

    // Попытка изменить заблокированный файл — 422 STAGE_FIELD_READ_ONLY.
    expect(() =>
      assertStageReadOnlyFields([fieldKey], current, {
        customFields: { '55700000-0000-4000-8000-000000000001': '\\\\srv\\b.pdf' },
      }),
    ).toThrowError(
      expect.objectContaining({ code: ErrorCode.STAGE_FIELD_READ_ONLY, httpStatus: 422 }),
    );
  });

  it('taskStagesWhere собирает фильтры по ролям, проекту, типу и recentClosedDays', () => {
    const viewer: Viewer = {
      id: 'u1',
      permissions: [],
      subordinateIds: [],
      visibleProjectIds: [],
      hiddenProjectIds: [],
      deciderTaskIds: ['t-dec'],
    };
    const now = new Date('2026-12-07T00:00:00.000Z');

    const deciderWhere = taskStagesWhere(viewer, 'u1', { role: 'decider', scope: 'mine' }, now);
    expect(JSON.stringify(deciderWhere)).toContain('t-dec');

    const assigneeWhere = taskStagesWhere(
      viewer,
      'u1',
      { role: 'assignee', scope: 'mine', projectId: 'p1', typeId: 'type1', recentClosedDays: 7 },
      now,
    );
    expect(JSON.stringify(assigneeWhere)).toContain('"assigneeId":"u1"');
    expect(JSON.stringify(assigneeWhere)).toContain('"projectId":"p1"');
    expect(JSON.stringify(assigneeWhere)).toContain('"typeId":"type1"');

    const creatorWhere = taskStagesWhere(viewer, 'u1', { role: 'creator', scope: 'mine' }, now);
    expect(JSON.stringify(creatorWhere)).toContain('"creatorId":"u1"');

    const coexWhere = taskStagesWhere(viewer, 'u1', { role: 'coexecutor', scope: 'mine' }, now);
    expect(JSON.stringify(coexWhere)).toContain('"role":"coexecutor"');
  });
});
