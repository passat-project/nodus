import { listSystemFieldLabel, ui, type CounterpartyListItem } from '@nodus/contracts';

import type { FilterFieldDef } from './list-filters.js';

/** Базовые видимые поля быстрого поповера Контрагентов по умолчанию (#1319). */
export const COUNTERPARTY_DEFAULT_VISIBLE_FIELDS: readonly string[] = [
  'shortName',
  'fullName',
  'unp',
  'address',
  'createdAt',
];

/** Поля `archived` (ожидают boolean на сервере в `counterpartyFilterSqlSpec`). */
export const COUNTERPARTY_BOOLEAN_FIELDS: ReadonlySet<string> = new Set(['archived']);

/**
 * Реестр фильтруемых полей Контрагентов (#1319, поднято в `shared/views` для #1749):
 * ключи 1:1 совпадают с `counterpartyFilterSqlSpec` (`shortName`, `fullName`, `unp`,
 * `address`, `archived`, `createdAt`).
 */
export function counterpartyFilterDefs(): FilterFieldDef<CounterpartyListItem>[] {
  return [
    {
      id: 'shortName',
      label: listSystemFieldLabel('counterparty', 'shortName'),
      type: 'text',
      defaultVisible: true,
      match: () => true,
    },
    {
      id: 'fullName',
      label: listSystemFieldLabel('counterparty', 'fullName'),
      type: 'text',
      defaultVisible: true,
      match: () => true,
    },
    {
      id: 'unp',
      label: listSystemFieldLabel('counterparty', 'unp'),
      type: 'text',
      defaultVisible: true,
      match: () => true,
    },
    {
      id: 'address',
      label: listSystemFieldLabel('counterparty', 'address'),
      type: 'text',
      defaultVisible: true,
      match: () => true,
    },
    {
      id: 'createdAt',
      label: listSystemFieldLabel('counterparty', 'createdAt'),
      type: 'dateRange',
      defaultVisible: true,
      match: () => true,
    },
    {
      id: 'archived',
      label: ui.counterparties.showArchived,
      type: 'select',
      booleanValue: true,
      placeholder: ui.customFields.value.no,
      options: [
        { value: 'true', label: ui.customFields.value.yes },
        { value: 'false', label: ui.customFields.value.no },
      ],
      match: () => true,
    },
  ];
}
