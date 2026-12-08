import { describe, expect, it, vi } from 'vitest';
import { creationFormSchema, ErrorCode } from '@nodus/contracts';

import type { Viewer } from '../access/task-visibility.js';
import {
  assertInitialStageReadOnlyFields,
  assertStageReadOnlyFields,
} from './task-field-locks.guard.js';
import { TaskFormulaService } from './task-formula.service.js';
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

    // Попытка изменить заблокированный файл — 422 STAGE_FIELD_READ_ONLY с `details.fields`.
    expect(() =>
      assertStageReadOnlyFields([fieldKey], current, {
        customFields: { '55700000-0000-4000-8000-000000000001': '\\\\srv\\b.pdf' },
      }),
    ).toThrowError(
      expect.objectContaining({
        code: ErrorCode.STAGE_FIELD_READ_ONLY,
        httpStatus: 422,
        details: { fields: [fieldKey] },
      }),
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

  it('TaskFormulaService.save и remove отклоняют правку поля из readOnlyFields стадии (422)', async () => {
    const fieldId = '55700000-0000-4000-8000-000000000001';
    const user = { id: 'u1', email: 'u1@nodus.by', displayName: 'U1', permissions: [] };
    const row = {
      id: 't1',
      creatorId: 'u1',
      assigneeId: 'u1',
      projectId: null,
      stageId: 'st-issued',
      typeId: 'type-1',
      participants: [],
      fieldLocks: {},
    };
    const svc = new TaskFormulaService(
      { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) } as never,
      { visibleRow: vi.fn(async () => row) } as never,
      { lock: vi.fn(async () => undefined), findWithParticipants: vi.fn(async () => row) } as never,
      { apply: vi.fn() } as never,
      { supplement: vi.fn(async (roles: string[]) => roles) } as never,
      { save: vi.fn(), remove: vi.fn(), depthOf: vi.fn() } as never,
      {} as never,
      {} as never,
      {
        stagesByIds: vi.fn(async () => [{ id: 'st-issued', readOnlyFields: [`cf.${fieldId}`] }]),
      } as never,
    );

    await expect(
      svc.save(user, 't1', fieldId, { kind: 'literal', value: '\\\\srv\\hack.pdf' }),
    ).rejects.toMatchObject({ code: ErrorCode.STAGE_FIELD_READ_ONLY });
    await expect(svc.remove(user, 't1', fieldId)).rejects.toMatchObject({
      code: ErrorCode.STAGE_FIELD_READ_ONLY,
    });
  });

  it('assertInitialStageReadOnlyFields блокирует передачу readOnlyFields при POST /tasks, но пропускает пресеты (SEC-1)', () => {
    const fieldId = '55700000-0000-4000-8000-000000000002';
    const fieldKey = `cf.${fieldId}` as const;
    const emptyForm = creationFormSchema.parse({ fields: [], chips: [] });
    expect(() =>
      assertInitialStageReadOnlyFields(
        [fieldKey],
        { title: 'Задание', customFields: { [fieldId]: 99 } },
        emptyForm,
      ),
    ).toThrowError(
      expect.objectContaining({
        code: ErrorCode.STAGE_FIELD_READ_ONLY,
        httpStatus: 422,
        details: { fields: [fieldKey] },
      }),
    );
    // Без передачи запрещённого поля или при скрытом пресете формы — проходит.
    expect(() =>
      assertInitialStageReadOnlyFields([fieldKey], { title: 'Задание' }, emptyForm),
    ).not.toThrow();
    expect(() =>
      assertInitialStageReadOnlyFields(
        [fieldKey],
        { title: 'Задание', customFields: { [fieldId]: 1 } },
        creationFormSchema.parse({
          fields: [{ key: fieldKey, label: 'Версия', required: false, preset: 1 }],
          chips: [],
        }),
      ),
    ).not.toThrow();
    // При блокировке `'project'` передача `nodeId` отклоняется даже при пресете `'project'`.
    expect(() =>
      assertInitialStageReadOnlyFields(
        ['project'],
        { title: 'Подзадача', nodeId: '55700000-0000-4000-8000-000000000099' },
        creationFormSchema.parse({
          fields: [
            {
              key: 'project',
              label: 'Проект',
              required: false,
              preset: '55700000-0000-4000-8000-000000000010',
            },
          ],
          chips: [],
        }),
      ),
    ).toThrowError(
      expect.objectContaining({
        code: ErrorCode.STAGE_FIELD_READ_ONLY,
        details: { fields: ['project'] },
      }),
    );
  });
});
