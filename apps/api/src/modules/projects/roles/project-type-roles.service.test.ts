import { describe, expect, it, vi } from 'vitest';
import { ErrorCode, Permission, projectSchemeDocumentSchema } from '@nodus/contracts';

import { ProjectTypeRolesService } from './project-type-roles.service.js';

const TYPE_ID = '11111111-1111-4111-8111-111111111111';
const FIELD_U = '22222222-2222-4222-8222-222222222222';
const FIELD_STR = '33333333-3333-4333-8333-333333333333';
const DEPT_ID = '44444444-4444-4444-8444-444444444444';
const P_OPEN = '55555555-5555-4555-8555-555555555555';
const P_SEC = '66666666-6666-4666-8666-666666666666';
const ACTOR_ID = '77777777-7777-4777-8777-777777777777';

describe('ProjectTypeRolesService (#38)', () => {
  function setup() {
    const typeRow = {
      id: TYPE_ID,
      name: 'Договор',
      form: { fields: [] },
      roles: [
        {
          id: 'r-1',
          fieldId: FIELD_U,
          name: 'Архитекторы',
          source: { kind: 'none' },
          showInForm: true,
        },
      ],
      scheme: projectSchemeDocumentSchema.parse({
        areas: [],
        cards: [
          {
            id: 'c1',
            areaId: null,
            typeId: TYPE_ID,
            name: 'Работа',
            title: { kind: 'literal', value: 'Работа' },
            assignee: { kind: 'project_type_role', fieldId: FIELD_U },
            position: { x: 0, y: 0 },
          },
        ],
        edges: [],
        milestones: [],
      }),
    };
    const types = {
      lockForms: vi.fn(),
      findById: vi.fn(async () => typeRow),
      list: vi.fn(async () => [typeRow]),
      update: vi.fn(async () => typeRow),
      listActiveProjectSchemes: vi.fn(async () => [
        {
          id: P_OPEN,
          name: 'Открытый',
          visibility: 'open',
          folderTreeJson: null,
          schemeJson: typeRow.scheme,
        },
        {
          id: P_SEC,
          name: 'Секретный',
          visibility: 'secret',
          folderTreeJson: null,
          schemeJson: typeRow.scheme,
        },
      ]),
    };
    const projects = { participantProjectIds: vi.fn(async () => []) };
    const customFields = {
      lockRegistry: vi.fn(),
      definitions: vi.fn(async () => [
        { id: FIELD_U, type: 'user', isCompany: false },
        { id: FIELD_STR, type: 'short_text', isCompany: false },
      ]),
      createUserFieldForPlace: vi.fn(async () => ({ id: '88888888-8888-4888-8888-888888888888' })),
      ensureBindings: vi.fn(),
    };
    const service = new ProjectTypeRolesService(
      { run: (fn: (tx: unknown) => Promise<unknown>) => fn({}) } as never,
      types as never,
      projects as never,
      {} as never,
      { emit: vi.fn() } as never,
      customFields as never,
      { filterActiveUserIds: vi.fn(async (ids: string[]) => ids) } as never,
      {
        departmentRefs: vi.fn(async () => [{ id: DEPT_ID, name: 'Отдел', isActive: true }]),
      } as never,
    );
    return { service, types, customFields };
  }

  it('отклоняет привязку атрибута не типа user при создании роли', async () => {
    const { service } = setup();
    await expect(
      service.create(
        TYPE_ID,
        { name: 'Неверная', fieldId: FIELD_STR, source: { kind: 'none' }, showInForm: true },
        ACTOR_ID,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
  });

  it('создаёт роль с новым атрибутом user и источником department_head', async () => {
    const { service, types, customFields } = setup();
    const created = await service.create(
      TYPE_ID,
      {
        name: 'Сметный отдел',
        source: { kind: 'department_head', departmentId: DEPT_ID },
        showInForm: true,
      },
      ACTOR_ID,
    );
    expect(created.name).toBe('Сметный отдел');
    expect(customFields.createUserFieldForPlace).toHaveBeenCalled();
    expect(types.update).toHaveBeenCalled();
  });

  it('usage скрывает чужие секретные проекты без project.view_secret (I8) и показывает с правом', async () => {
    const { service } = setup();
    const regular = await service.usage(TYPE_ID, 'r-1', {
      id: ACTOR_ID,
      email: 'u@n',
      displayName: 'U',
      permissions: [Permission.PROJECT_SETUP_MANAGE],
    });
    expect(regular.projects.map((p) => p.id)).toEqual([P_OPEN]);

    const secretViewer = await service.usage(TYPE_ID, 'r-1', {
      id: ACTOR_ID,
      email: 'a@n',
      displayName: 'A',
      permissions: [Permission.PROJECT_SETUP_MANAGE, Permission.PROJECT_VIEW_SECRET],
    });
    expect(secretViewer.projects.map((p) => p.id).sort()).toEqual([P_OPEN, P_SEC].sort());
  });
});
