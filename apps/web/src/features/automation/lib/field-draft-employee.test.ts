import { describe, expect, it } from 'vitest';
import type { CustomFieldDefinition } from '@nodus/contracts';
import { createCustomFieldBodySchema, updateCustomFieldBodySchema } from '@nodus/contracts';

import { draftOf, emptyDraft, withFamily } from './field-draft.js';
import { createBody, patchBody } from './field-draft-bodies.js';

const ID = '50000000-0000-4000-8000-000000000001';

/** Собирает фикстуру определения атрибута для тестов «Карточки сотрудника» (#814/#815). */
function definition(partial: Partial<CustomFieldDefinition>): CustomFieldDefinition {
  return {
    id: ID,
    number: 1,
    type: 'text',
    name: 'Атрибут',
    hint: null,
    settings: {},
    dictionary: null,
    defaultValue: null,
    defaultRefs: [],
    reportIndexed: false,
    isCompany: false,
    companyValue: null,
    bindings: {
      processTypeIds: [],
      projectTypeIds: [],
      nodeKindIds: [],
      registryIds: [],
      resourceTypeIds: [],
      employeeCard: false,
    },
    sortOrder: 0,
    createdAt: '2026-10-25T00:00:00.000Z',
    updatedAt: '2026-10-25T00:00:00.000Z',
    ...partial,
  };
}

describe('«Карточка сотрудника» (#814, #815): тело создания и правки', () => {
  const employeeDraft = {
    ...withFamily(emptyDraft, 'text'),
    name: 'Юридическая должность',
    bindings: { ...emptyDraft.bindings, employeeCard: true },
  };

  it('создание: employeeCard в bindings, умолчание и отчёты уходят как есть', () => {
    const body = createBody(employeeDraft, {
      defaultValue: { kind: 'static', value: 'Юрист' } as never,
    });
    expect(body.bindings).toEqual(expect.objectContaining({ employeeCard: true }));
    expect(body.defaultValue).toEqual({ kind: 'static', value: 'Юрист' });
    expect(body.reportIndexed).toBe(false);
    expect(createCustomFieldBodySchema.safeParse(body).success).toBe(true);
  });

  it('обязательность при приглашении уходит только с карточкой сотрудника', () => {
    const draft = {
      ...employeeDraft,
      requiredOnInvite: true,
    };
    expect(createBody(draft, {}).requiredOnInvite).toBe(true);
    expect(
      createBody({ ...draft, bindings: { ...draft.bindings, employeeCard: false } }, {})
        .requiredOnInvite,
    ).toBe(false);
  });

  it('правка: включение обязательности уходит в тело', () => {
    const saved = definition({
      bindings: {
        processTypeIds: [],
        projectTypeIds: [],
        nodeKindIds: [],
        registryIds: [],
        resourceTypeIds: [],
        employeeCard: true,
      },
    });
    const draft = { ...draftOf(saved, []), requiredOnInvite: true };
    expect(patchBody(saved, draft, null)).toMatchObject({ requiredOnInvite: true });
  });

  it('правка: снятие галочки уходит в bindings, механики записей отправляются', () => {
    const saved = definition({
      name: 'Юридическая должность',
      bindings: {
        processTypeIds: [],
        projectTypeIds: [],
        nodeKindIds: [],
        registryIds: [],
        resourceTypeIds: [],
        employeeCard: true,
      },
    });
    const draft = {
      ...employeeDraft,
      name: 'Юр. должность',
      bindings: { ...saved.bindings, processTypeIds: [ID], employeeCard: false },
      defaultMode: 'static' as const,
      defaultValue: { kind: 'static' as const, value: 'Юрист' },
      reportIndexed: true,
    };
    const body = patchBody(saved, draft, { kind: 'static', value: 'Юрист' });
    expect(body).toEqual(
      expect.objectContaining({
        name: 'Юр. должность',
        bindings: expect.objectContaining({ employeeCard: false, processTypeIds: [ID] }),
        defaultValue: { kind: 'static', value: 'Юрист' },
        reportIndexed: true,
      }),
    );
    expect(body).not.toHaveProperty('isEmployee');
    expect(updateCustomFieldBodySchema.safeParse(body).success).toBe(true);
  });
});
