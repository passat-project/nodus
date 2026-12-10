import { describe, expect, it, vi } from 'vitest';
import {
  ErrorCode,
  PROJECT_ROLE_LIMITS,
  projectSchemeDocumentSchema,
  type ProjectTypeRole,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import {
  ProjectTypeRolesService,
  schemeReferencesRoleField,
} from './project-type-roles.service.js';

const TYPE_ID = '00000000-0000-4000-8000-000000000001';
const FIELD_U1 = '00000000-0000-4000-8000-000000000010';
const FIELD_U2 = '00000000-0000-4000-8000-000000000011';
const USER_1 = '00000000-0000-4000-8000-000000000020';
const DEPT_1 = '00000000-0000-4000-8000-000000000030';
const PROJ_SEC = '00000000-0000-4000-8000-000000000040';
const ACTOR_ID = '00000000-0000-4000-8000-000000000099';

/** Создаёт экземпляр ProjectTypeRolesService с управляемыми моками. */
function makeSetup(
  opts: {
    typeRow?: Record<string, unknown> | null;
    activeUserIds?: string[];
    deptRefs?: { id: string; isActive: boolean }[];
    participantProjectIds?: string[];
    withCreateUserField?: boolean;
  } = {},
) {
  const defaultScheme = projectSchemeDocumentSchema.parse({
    areas: [],
    cards: [
      {
        id: 'c1',
        areaId: null,
        typeId: TYPE_ID,
        name: 'Работа',
        title: { kind: 'literal', value: 'Работа' },
        assignee: { kind: 'project_type_role', fieldId: FIELD_U1 },
        position: { x: 0, y: 0 },
      },
    ],
    edges: [],
    milestones: [],
  });
  const typeRow =
    opts.typeRow !== undefined
      ? opts.typeRow
      : {
          id: TYPE_ID,
          name: 'Объект',
          form: { fields: [{ fieldId: FIELD_U1, state: 'optional' }] },
          roles: [
            {
              id: 'r-1',
              fieldId: FIELD_U1,
              name: 'ГИП',
              source: { kind: 'none' },
              showInForm: true,
            } satisfies ProjectTypeRole,
          ],
          scheme: defaultScheme,
        };
  const types = {
    lockForms: vi.fn(),
    findById: vi.fn(async () => typeRow),
    list: vi.fn(async () => (typeRow ? [typeRow] : [])),
    update: vi.fn(async (_tx: unknown, _id: string, patch: Record<string, unknown>) => ({
      ...typeRow,
      ...patch,
    })),
    listActiveProjectSchemes: vi.fn(async () => [
      { id: PROJ_SEC, name: 'Секретный объект', visibility: 'secret', schemeJson: defaultScheme },
    ]),
  };
  const customFields = {
    lockRegistry: vi.fn(),
    definitions: vi.fn(async () => [
      { id: FIELD_U1, type: 'user', isCompany: false },
      { id: FIELD_U2, type: 'user', isCompany: false },
    ]),
    ensureBindings: vi.fn(),
    ...(opts.withCreateUserField !== false
      ? { createUserFieldForPlace: vi.fn(async () => ({ id: FIELD_U2 })) }
      : {}),
  };
  const eventBus = { emit: vi.fn(async () => undefined) };
  const service = new ProjectTypeRolesService(
    { run: (fn: (tx: unknown) => Promise<unknown>) => fn({}) } as never,
    types as never,
    { participantProjectIds: vi.fn(async () => opts.participantProjectIds ?? []) } as never,
    eventBus as never,
    customFields as never,
    { filterActiveUserIds: vi.fn(async () => opts.activeUserIds ?? [USER_1]) } as never,
    {
      departmentRefs: vi.fn(async () => opts.deptRefs ?? [{ id: DEPT_1, isActive: true }]),
    } as never,
  );
  return { service, types, customFields, eventBus };
}

describe('ProjectTypeRolesService — покрытие веток', () => {
  it('list возвращает список ролей и бросает 404 если тип не найден', async () => {
    const { service } = makeSetup();
    expect(await service.list(TYPE_ID)).toHaveLength(1);

    const missing = makeSetup({ typeRow: null });
    await expect(missing.service.list(TYPE_ID)).rejects.toThrow(DomainException);
  });

  it('create проверяет 404, лимит ролей, дубль fieldId, showInForm=false, валидацию source и отсутствие createUserFieldForPlace', async () => {
    await expect(
      makeSetup({ typeRow: null }).service.create(
        TYPE_ID,
        { name: 'Роль', source: { kind: 'none' }, showInForm: false },
        ACTOR_ID,
      ),
    ).rejects.toThrow(DomainException);

    // Лимит ролей на тип проекта.
    const maxRoles = Array.from({ length: PROJECT_ROLE_LIMITS.maxPerType }, (_, i) => ({
      id: `r-${i}`,
      fieldId: FIELD_U1,
      name: `R${i}`,
      source: { kind: 'none' as const },
      showInForm: false,
    }));
    await expect(
      makeSetup({ typeRow: { id: TYPE_ID, form: { fields: [] }, roles: maxRoles } }).service.create(
        TYPE_ID,
        { name: 'Лишняя', source: { kind: 'none' }, showInForm: false },
        ACTOR_ID,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    // Дубль fieldId -> 409 Conflict.
    await expect(
      makeSetup().service.create(
        TYPE_ID,
        { name: 'Дубль', fieldId: FIELD_U1, source: { kind: 'none' }, showInForm: false },
        ACTOR_ID,
      ),
    ).rejects.toThrow(DomainException);

    // Неактивный пользователь и неактивное подразделение в source -> 422.
    await expect(
      makeSetup({ activeUserIds: [] }).service.create(
        TYPE_ID,
        { name: 'Роль', source: { kind: 'user', userId: USER_1 }, showInForm: false },
        ACTOR_ID,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    await expect(
      makeSetup({ deptRefs: [] }).service.create(
        TYPE_ID,
        {
          name: 'Роль',
          source: { kind: 'department_head', departmentId: DEPT_1 },
          showInForm: false,
        },
        ACTOR_ID,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    // Отсутствует createUserFieldForPlace -> 422.
    await expect(
      makeSetup({ withCreateUserField: false }).service.create(
        TYPE_ID,
        { name: 'Роль', source: { kind: 'none' }, showInForm: false },
        ACTOR_ID,
      ),
    ).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });

    // Успешное создание по существующему fieldId с showInForm=false и источником user.
    const ok = makeSetup();
    const role = await ok.service.create(
      TYPE_ID,
      {
        name: 'ГАП',
        fieldId: FIELD_U2,
        source: { kind: 'user', userId: USER_1 },
        showInForm: false,
      },
      ACTOR_ID,
    );
    expect(role.fieldId).toBe(FIELD_U2);
    expect(ok.customFields.ensureBindings).toHaveBeenCalled();
  });

  it('update обновляет поля роли, добавляет/удаляет слот формы и обрабатывает 404', async () => {
    await expect(
      makeSetup({ typeRow: null }).service.update(TYPE_ID, 'r-1', { name: 'X' }, ACTOR_ID),
    ).rejects.toThrow(DomainException);
    await expect(
      makeSetup().service.update(TYPE_ID, 'missing-role', { name: 'X' }, ACTOR_ID),
    ).rejects.toThrow(DomainException);

    // Снятие showInForm=false убирает слот из формы.
    const setupRemoveSlot = makeSetup();
    const removed = await setupRemoveSlot.service.update(
      TYPE_ID,
      'r-1',
      { name: 'Новый ГИП', source: { kind: 'user', userId: USER_1 }, showInForm: false },
      ACTOR_ID,
    );
    expect(removed.name).toBe('Новый ГИП');
    expect(setupRemoveSlot.types.update).toHaveBeenCalledWith(
      expect.anything(),
      TYPE_ID,
      expect.objectContaining({ form: { fields: [] } }),
    );

    // Включение showInForm=true добавляет слот, если его не было.
    const setupAddSlot = makeSetup({
      typeRow: {
        id: TYPE_ID,
        name: 'Объект',
        form: { fields: [] },
        roles: [
          {
            id: 'r-1',
            fieldId: FIELD_U1,
            name: 'ГИП',
            source: { kind: 'none' },
            showInForm: false,
          },
        ],
      },
    });
    await setupAddSlot.service.update(TYPE_ID, 'r-1', { showInForm: true }, ACTOR_ID);
    expect(setupAddSlot.types.update).toHaveBeenCalledWith(
      expect.anything(),
      TYPE_ID,
      expect.objectContaining({ form: { fields: [{ fieldId: FIELD_U1, state: 'optional' }] } }),
    );
  });

  it('remove и usage обрабатывают 404, удаление и секретный проект с участником', async () => {
    await expect(
      makeSetup({ typeRow: null }).service.remove(TYPE_ID, 'r-1', ACTOR_ID),
    ).rejects.toThrow(DomainException);
    await expect(makeSetup().service.remove(TYPE_ID, 'missing', ACTOR_ID)).rejects.toThrow(
      DomainException,
    );

    const ok = makeSetup();
    await ok.service.remove(TYPE_ID, 'r-1', ACTOR_ID);
    expect(ok.types.update).toHaveBeenCalledWith(expect.anything(), TYPE_ID, { roles: [] });

    await expect(
      makeSetup({ typeRow: null }).service.usage(TYPE_ID, 'r-1', {
        id: ACTOR_ID,
        email: 'a@b',
        displayName: 'A',
        permissions: [],
      }),
    ).rejects.toThrow(DomainException);
    await expect(
      makeSetup().service.usage(TYPE_ID, 'missing', {
        id: ACTOR_ID,
        email: 'a@b',
        displayName: 'A',
        permissions: [],
      }),
    ).rejects.toThrow(DomainException);

    // Участник секретного проекта видит его в usage и без project.view_secret.
    const participantUsage = await makeSetup({ participantProjectIds: [PROJ_SEC] }).service.usage(
      TYPE_ID,
      'r-1',
      { id: ACTOR_ID, email: 'a@b', displayName: 'A', permissions: [] },
    );
    expect(participantUsage.projects).toEqual([{ id: PROJ_SEC, name: 'Секретный объект' }]);
    expect(
      schemeReferencesRoleField({ cards: [{ assignee: { kind: 'project_role' } }] }, FIELD_U1),
    ).toBe(false);
  });
});
