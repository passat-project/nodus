import { describe, expect, it, vi } from 'vitest';
import { ErrorCode } from '@nodus/contracts';

import { ProjectTypeRolesService } from './project-type-roles.service.js';

const TYPE_ID = '38000000-0000-4000-8000-000000000001';
const FIELD_U2 = '38000000-0000-4000-8000-000000000012';
const ACTOR_ID = '38000000-0000-4000-8000-000000000099';

function makeService(typeRow: {
  id: string;
  name: string;
  form: { fields: unknown[] };
  roles: unknown[];
}) {
  const types = {
    lockForms: vi.fn().mockResolvedValue(undefined),
    findById: vi.fn().mockResolvedValue(typeRow),
    update: vi.fn().mockResolvedValue(undefined),
  };
  const customFields = {
    lockRegistry: vi.fn().mockResolvedValue(undefined),
    definitions: vi.fn().mockResolvedValue([{ id: FIELD_U2, type: 'user', isCompany: false }]),
    ensureBindings: vi.fn().mockResolvedValue(undefined),
  };
  const service = new ProjectTypeRolesService(
    { run: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})) } as never,
    types as never,
    {} as never,
    { emit: vi.fn().mockResolvedValue(undefined) } as never,
    customFields as never,
    { filterActiveUserIds: vi.fn().mockResolvedValue([]) } as never,
    { departmentRefs: vi.fn().mockResolvedValue([]) } as never,
  );
  return { service, types };
}

describe('ProjectTypeRolesService: лимит 30 слотов формы типа проекта (W1-03-1, #1918)', () => {
  const thirtySlots = Array.from({ length: 30 }, (_, i) => ({
    fieldId: `38000000-0000-4000-8000-${String(i + 100).padStart(12, '0')}`,
    state: i === 0 ? 'required' : 'optional',
  }));

  it('при 30 полях в форме создание 31-й роли с showInForm=true возвращает 422 и не портит форму', async () => {
    const { service, types } = makeService({
      id: TYPE_ID,
      name: 'Договор',
      form: { fields: thirtySlots },
      roles: [],
    });

    await expect(
      service.create(
        TYPE_ID,
        { name: 'Роль 31', fieldId: FIELD_U2, source: { kind: 'none' }, showInForm: true },
        ACTOR_ID,
      ),
    ).rejects.toMatchObject({
      code: ErrorCode.PROJECT_TYPE_FORM_INVALID,
      details: expect.objectContaining({ limit: 30, reason: 'fields_limit_reached' }),
    });
    expect(types.update).not.toHaveBeenCalled();

    // Без showInForm=true роль всё равно создаётся, а форма не меняется.
    await service.create(
      TYPE_ID,
      { name: 'Роль 31 скрытая', fieldId: FIELD_U2, source: { kind: 'none' }, showInForm: false },
      ACTOR_ID,
    );
    expect(types.update).toHaveBeenCalledTimes(1);
  });

  it('при 30 полях включение showInForm=true у существующей 31-й роли возвращает 422 и сохраняет 30 полей', async () => {
    const { service, types } = makeService({
      id: TYPE_ID,
      name: 'Договор',
      form: { fields: thirtySlots },
      roles: [
        {
          id: 'r-31',
          fieldId: FIELD_U2,
          name: 'Роль 31',
          source: { kind: 'none' },
          showInForm: false,
        },
      ],
    });

    await expect(
      service.update(TYPE_ID, 'r-31', { showInForm: true }, ACTOR_ID),
    ).rejects.toMatchObject({
      code: ErrorCode.PROJECT_TYPE_FORM_INVALID,
      details: expect.objectContaining({ limit: 30, reason: 'fields_limit_reached' }),
    });
    expect(types.update).not.toHaveBeenCalled();
  });
});
