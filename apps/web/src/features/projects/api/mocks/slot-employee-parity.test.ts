import { describe, expect, it } from 'vitest';

import { isEmployeeOnlyCard } from '@nodus/contracts';

import { demoCustomFieldDefinitions } from '../../../../shared/mocks/data/custom-fields.js';
import { kindFormIssues } from './node-form-rules.js';
import { projectTypeFormIssues } from './project-catalog-handlers.js';

/**
 * Паритет мок-мира с сервером по слотам форм (#814, C26): атрибут, живущий
 * ТОЛЬКО в карточке сотрудника, в форму типа проекта/вида папки не ставится —
 * публичный реестр сервера его не отдаёт, слот получает `unknown_field`.
 * Комбинированный (карточка + вид/тип) — обычный атрибут записи.
 */
describe('слоты форм: employee-only — unknown_field (#814)', () => {
  const employee = demoCustomFieldDefinitions.find((definition) => isEmployeeOnlyCard(definition))!;
  const form = { fields: [{ fieldId: employee.id, state: 'required' as const }] };

  it('тип проекта: employee-only слот отвергается как неизвестное поле', () => {
    expect(projectTypeFormIssues(form)).toEqual([
      { fieldId: employee.id, reason: 'unknown_field' },
    ]);
  });

  it('вид папки: employee-only слот отвергается как неизвестное поле', () => {
    expect(kindFormIssues({} as never, form as never)).toEqual([
      { fieldId: employee.id, reason: 'unknown_field' },
    ]);
  });
});
