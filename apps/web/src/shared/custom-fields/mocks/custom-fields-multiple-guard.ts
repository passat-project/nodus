import { ErrorCode, type CustomFieldDefinition } from '@nodus/contracts';
import { HttpResponse } from 'msw';

import { demoUserCards } from '../../mocks/data/users.js';
import { entitiesWithValue } from './custom-fields-mock-utils.js';

/**
 * Проверяет запрет сужения `settings.multiple: true → false` в MSW-моках (#1748):
 * если хотя бы у одной записи (или глобального значения) >1 элемента — возвращает 409.
 */
export function multipleNarrowingMockError(
  definition: CustomFieldDefinition,
  nextMultiple: boolean | undefined,
): ReturnType<typeof HttpResponse.json> | null {
  if (definition.settings.multiple !== true || nextMultiple !== false) return null;
  const holders = entitiesWithValue(definition.id);
  const allRecords = [
    ...holders.task,
    ...holders.letter,
    ...holders.project,
    ...holders.node,
    ...demoUserCards,
  ];
  let multiCount = allRecords.filter((rec) => {
    const val = rec.customFields[definition.id];
    return Array.isArray(val) && val.length > 1;
  }).length;
  if (
    definition.isCompany &&
    Array.isArray(definition.companyValue) &&
    definition.companyValue.length > 1
  ) {
    multiCount += 1;
  }
  if (multiCount === 0) return null;
  return HttpResponse.json(
    {
      code: ErrorCode.CUSTOM_FIELD_MULTIPLE_IN_USE,
      message: 'Cannot disable multiple mode while records have more than one value',
      details: { count: multiCount },
    },
    { status: 409 },
  );
}

/** Удаляет значения удалённого атрибута со всех демо-носителей (задачи, письма, проекты, папки, сотрудники). */
export function clearMockFieldValues(definitionId: string): void {
  const values = entitiesWithValue(definitionId);
  for (const item of [
    ...values.task,
    ...values.letter,
    ...values.project,
    ...values.node,
    ...demoUserCards.filter((c) => c.customFields[definitionId] !== undefined),
  ]) {
    const next = { ...item.customFields };
    delete next[definitionId];
    item.customFields = next;
  }
}
