import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { LetterStepTarget } from './letter-step-target.js';

/** Цель шагов кнопок для письма (#634): пишет через писатель полей письма,
 *  правила данных действуют (формульная ячейка, срок/приоритет — отказ),
 *  люди источника — в контексте письма. */

const LETTER = '00000000-0000-4000-8000-000000000701';
const FIELD = '00000000-0000-4000-8000-000000000702';
const TYPE = '00000000-0000-4000-8000-000000000703';
const ACTOR = '00000000-0000-4000-8000-000000000704';
const AUTHOR = '00000000-0000-4000-8000-000000000705';
const PROJECT = '00000000-0000-4000-8000-000000000706';
const MEMBER = '00000000-0000-4000-8000-000000000707';
const COAUTHOR = '00000000-0000-4000-8000-000000000708';

function setup(overrides: Record<string, unknown> = {}) {
  const letters = {
    lock: vi.fn(async () => void 0),
    findDetailById: vi.fn(async (): Promise<Record<string, unknown> | null> => ({
      id: LETTER,
      typeId: TYPE,
      createdBy: AUTHOR,
      projectId: null,
      customFields: {},
      ...overrides,
    })),
  };
  const fields = {
    lockedFieldIds: vi.fn(async () => new Set<string>()),
    applyFormulaValues: vi.fn(async () => []),
  };
  const resolution = { apply: vi.fn(async () => void 0) };
  const projects = { usersWithRoles: vi.fn(async (): Promise<string[]> => []) };
  const profiles = { filterActiveUserIds: vi.fn(async (ids: string[]) => ids) };
  const target = new LetterStepTarget(
    letters as never,
    fields as never,
    resolution as never,
    projects as never,
    profiles as never,
  );
  return { target, letters, fields, resolution, projects, profiles };
}

const by = { actorId: ACTOR };

describe('LetterStepTarget: запись полей шага (#634)', () => {
  it('значения атрибутов пишет писатель письма в транзакции нажатия', async () => {
    const kit = setup();
    await kit.target.writeFields({} as never, LETTER, { customFields: { [FIELD]: 'Вх-1' } }, by);
    expect(kit.fields.lockedFieldIds).toHaveBeenCalledWith({}, LETTER, [FIELD]);
    expect(kit.fields.applyFormulaValues).toHaveBeenCalledWith(
      {},
      {
        letterId: LETTER,
        values: { [FIELD]: 'Вх-1' },
        actorId: ACTOR,
      },
    );
  });

  it('пустые значения — писатель не зовётся', async () => {
    const kit = setup();
    await kit.target.writeFields({} as never, LETTER, {}, by);
    await kit.target.writeFields({} as never, LETTER, { customFields: {} }, by);
    expect(kit.fields.lockedFieldIds).not.toHaveBeenCalled();
    expect(kit.fields.applyFormulaValues).not.toHaveBeenCalled();
  });

  it('приоритета у письма нет — 422; срок проходит писателем реквизитов (#463)', async () => {
    const kit = setup();
    await expect(
      kit.target.writeFields({} as never, LETTER, { priority: 'high' }, by),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    expect(kit.resolution.apply).not.toHaveBeenCalled();
    expect(kit.fields.applyFormulaValues).not.toHaveBeenCalled();

    await kit.target.writeFields({} as never, LETTER, { deadline: '2026-12-01T10:00:00.000Z' }, by);
    expect(kit.resolution.apply).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ id: LETTER }),
      { deadline: '2026-12-01T10:00:00.000Z' },
      ACTOR,
    );
  });

  it('системные поля шага (резолюция и люди письма) — единым писателем', async () => {
    const kit = setup();
    await kit.target.writeFields(
      {} as never,
      LETTER,
      {
        system: {
          resolution: 'Подготовить ответ',
          executor: MEMBER,
          resolver: ACTOR,
          addressee: COAUTHOR,
        },
      },
      by,
    );
    expect(kit.resolution.apply).toHaveBeenCalledWith(
      {},
      expect.objectContaining({ id: LETTER }),
      {
        resolution: 'Подготовить ответ',
        executorId: MEMBER,
        resolverId: ACTOR,
        addresseeId: COAUTHOR,
      },
      ACTOR,
    );
    expect(kit.fields.applyFormulaValues).not.toHaveBeenCalled();
  });

  it('формульная ячейка — 422 FORMULA_CELL_LOCKED, записи нет', async () => {
    const kit = setup();
    kit.fields.lockedFieldIds.mockResolvedValueOnce(new Set([FIELD]));
    await expect(
      kit.target.writeFields({} as never, LETTER, { customFields: { [FIELD]: 'x' } }, by),
    ).rejects.toMatchObject({
      code: ErrorCode.FORMULA_CELL_LOCKED,
      details: { fields: [FIELD] },
    });
    expect(kit.fields.applyFormulaValues).not.toHaveBeenCalled();
  });

  it('повтор того же значения формулу не проверяет', async () => {
    const kit = setup({ customFields: { [FIELD]: 'Вх-1' } });
    await kit.target.writeFields({} as never, LETTER, { customFields: { [FIELD]: 'Вх-1' } }, by);
    expect(kit.fields.lockedFieldIds).not.toHaveBeenCalled();
  });
});

describe('LetterStepTarget: люди источника (#634)', () => {
  it('users — уникальные id в порядке источника', async () => {
    const kit = setup();
    await expect(
      kit.target.resolvePeople({} as never, LETTER, {
        kind: 'users',
        userIds: [MEMBER, COAUTHOR, MEMBER],
      }),
    ).resolves.toEqual([MEMBER, COAUTHOR]);
    expect(kit.profiles.filterActiveUserIds).toHaveBeenCalledWith([MEMBER, COAUTHOR], {});
  });

  it('уволенный сотрудник источником людей не становится', async () => {
    const kit = setup();
    kit.profiles.filterActiveUserIds.mockResolvedValueOnce([COAUTHOR]);
    await expect(
      kit.target.resolvePeople({} as never, LETTER, {
        kind: 'users',
        userIds: [MEMBER, COAUTHOR],
      }),
    ).resolves.toEqual([COAUTHOR]);
  });

  it('record/creator — автор письма, прочие роли пусты', async () => {
    const kit = setup();
    await expect(
      kit.target.resolvePeople({} as never, LETTER, { kind: 'record', role: 'creator' }),
    ).resolves.toEqual([AUTHOR]);
    await expect(
      kit.target.resolvePeople({} as never, LETTER, { kind: 'record', role: 'assignee' }),
    ).resolves.toEqual([]);
  });

  it('field — значения атрибута «Сотрудник(и)» письма', async () => {
    const kit = setup({ customFields: { [FIELD]: [MEMBER, COAUTHOR, MEMBER] } });
    await expect(
      kit.target.resolvePeople({} as never, LETTER, { kind: 'field', field: `cf.${FIELD}` }),
    ).resolves.toEqual([MEMBER, COAUTHOR]);
  });

  it('project_role — роли проекта письма; без проекта и manager_of — пусто', async () => {
    const withProject = setup({ projectId: PROJECT });
    withProject.projects.usersWithRoles.mockResolvedValue([MEMBER, MEMBER]);
    await expect(
      withProject.target.resolvePeople({} as never, LETTER, {
        kind: 'project_role',
        role: 'participant',
      }),
    ).resolves.toEqual([MEMBER]);
    expect(withProject.projects.usersWithRoles).toHaveBeenCalledWith(PROJECT, ['participant'], {});

    const withoutProject = setup();
    await expect(
      withoutProject.target.resolvePeople({} as never, LETTER, {
        kind: 'project_role',
        role: 'manager',
      }),
    ).resolves.toEqual([]);
    await expect(
      withoutProject.target.resolvePeople({} as never, LETTER, {
        kind: 'manager_of',
        of: 'creator',
      }),
    ).resolves.toEqual([]);
  });

  it('несуществующее письмо — источники пусты', async () => {
    const kit = setup();
    kit.letters.findDetailById.mockResolvedValueOnce(null);
    await expect(
      kit.target.resolvePeople({} as never, LETTER, { kind: 'record', role: 'creator' }),
    ).resolves.toEqual([]);
  });
});
