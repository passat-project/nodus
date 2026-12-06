import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, type AuthUser } from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import { LetterAssignmentsService } from './letter-assignments.service.js';

/**
 * Блок «Поручения» письма (#463): строки — видимые смотрящему задачи,
 * созданные из письма; итог — по ним же (скрытая задача не влияет ни на
 * «закрыто», ни на сумму часов); невидимое письмо — 404 без оракула.
 */

const LETTER = '46300000-0000-4000-8000-000000000101';
const VIEWER = '46300000-0000-4000-8000-000000000102';
const ASSIGNEE = '46300000-0000-4000-8000-000000000103';

const user: AuthUser = {
  id: VIEWER,
  email: 'viewer@nodus.by',
  displayName: 'Смотрящий',
  permissions: [],
};

function created(overrides: Record<string, unknown> = {}) {
  return {
    id: '46300000-0000-4000-8000-000000000201',
    number: 12,
    title: 'Подготовить ответ',
    typeId: 'type',
    stageId: 'stage-work',
    stageName: 'В работе',
    stageColor: null,
    systemState: 'active',
    outcome: null,
    assigneeId: ASSIGNEE,
    deadline: '2026-12-01T00:00:00.000Z',
    spentMinutes: 30,
    spentWithSubtasks: 60,
    hasResult: false,
    createdAt: '2026-11-20T09:00:00.000Z',
    ...overrides,
  };
}

function setup(rows: Record<string, unknown>[] = [created()]) {
  const query = { visibleRow: vi.fn(async () => ({ id: LETTER })) };
  const origins = { createdFrom: vi.fn(async () => rows) };
  const profiles = {
    findRefs: vi.fn(async () => [{ id: ASSIGNEE, displayName: 'Петров' }]),
  };
  const service = new LetterAssignmentsService(query as never, origins as never, profiles as never);
  return { service, query, origins, profiles };
}

describe('LetterAssignmentsService (#463)', () => {
  it('невидимое письмо — 404 без оракула (та же проверка, что у карточки)', async () => {
    const kit = setup();
    kit.query.visibleRow.mockRejectedValueOnce(DomainException.notFound('Letter not found'));
    await expect(kit.service.list(user, LETTER)).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    expect(kit.origins.createdFrom).not.toHaveBeenCalled();
  });

  it('поручения видны только смотрящему: строки и итог — по порту задач', async () => {
    const kit = setup();
    await kit.service.list(user, LETTER);
    expect(kit.origins.createdFrom).toHaveBeenCalledWith({ kind: 'letter', id: LETTER }, user);
  });

  it('строка поручения: стадия в форме taskStageSchema, ссылка ответственного', async () => {
    const kit = setup();
    const result = await kit.service.list(user, LETTER);
    expect(result.items[0]).toMatchObject({
      taskId: '46300000-0000-4000-8000-000000000201',
      number: 12,
      title: 'Подготовить ответ',
      stage: {
        id: 'stage-work',
        name: 'В работе',
        order: 0,
        systemState: 'active',
        // Цвет каталога null — цвет по умолчанию строки (как у письма).
        color: 'neutral',
        outcome: null,
      },
      outcome: null,
      assignee: { id: ASSIGNEE, displayName: 'Петров' },
      deadline: '2026-12-01T00:00:00.000Z',
      spentMinutes: 30,
      spentWithSubtasks: 60,
      hasResult: false,
    });
  });

  it('закрыто — сколько с итогом; сумма часов — с подзадачами', async () => {
    const kit = setup([
      created({ outcome: 'success', spentWithSubtasks: 60 }),
      created({
        id: '46300000-0000-4000-8000-000000000202',
        outcome: null,
        spentWithSubtasks: 30,
        assigneeId: null,
      }),
      created({
        id: '46300000-0000-4000-8000-000000000203',
        outcome: 'cancelled',
        spentWithSubtasks: 10,
      }),
    ]);
    const result = await kit.service.list(user, LETTER);
    expect(result.closed).toBe(2);
    expect(result.spentMinutes).toBe(100);
    expect(result.items[1]?.assignee).toBeNull();
  });

  it('поручений нет — пустой блок и нулевой итог', async () => {
    const kit = setup([]);
    await expect(kit.service.list(user, LETTER)).resolves.toEqual({
      items: [],
      closed: 0,
      spentMinutes: 0,
    });
    expect(kit.profiles.findRefs).not.toHaveBeenCalled();
  });
});
