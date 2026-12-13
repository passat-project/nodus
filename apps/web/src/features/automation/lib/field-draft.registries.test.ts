import { describe, expect, it } from 'vitest';
import { createCustomFieldBodySchema, type CustomFieldDefinition } from '@nodus/contracts';

import { draftDefinition, draftIssues, draftOf, emptyDraft, withFamily } from './field-draft.js';
import { createBody } from './field-draft-bodies.js';

const REG_ID = '50000000-0000-4000-8000-000000000099';

describe('черновик атрибута «Строка реестра» (registry_row, #636)', () => {
  it('требует registryId в draftIssues, передаёт его в createBody/draftDefinition и сохраняет в draftOf', () => {
    const noReg = { ...withFamily(emptyDraft, 'registry_row'), name: 'Запись реестра' };
    expect(draftIssues(noReg)).toEqual(['registry']);

    const withReg = { ...noReg, settings: { registryId: REG_ID } };
    expect(draftIssues(withReg)).toEqual([]);
    expect(draftDefinition(withReg, null)?.settings).toEqual({ registryId: REG_ID });

    const body = createBody(withReg, {});
    expect(body.settings).toEqual({ registryId: REG_ID });
    expect(createCustomFieldBodySchema.safeParse(body).success).toBe(true);

    const saved = {
      id: '50000000-0000-4000-8000-000000000001',
      number: 1,
      type: 'registry_row',
      name: 'Запись реестра',
      hint: null,
      settings: { registryId: REG_ID },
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
      createdAt: '2026-12-03T00:00:00.000Z',
      updatedAt: '2026-12-03T00:00:00.000Z',
    } as CustomFieldDefinition;
    expect(draftOf(saved, []).settings.registryId).toBe(REG_ID);
  });
});
