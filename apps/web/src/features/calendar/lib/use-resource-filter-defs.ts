import { useMemo } from 'react';
import {
  listSystemFieldLabel,
  ui,
  type CustomFieldValues,
  type Resource,
  type ResourceType,
} from '@nodus/contracts';

import { useActiveUsersList } from '../../../shared/api/users-list.js';
import { useCustomFieldFilterDefs } from '../../../shared/custom-fields/filter-defs.js';
import { customFieldValuesOf } from '../../../shared/custom-fields/queries.js';
import type { FilterFieldDef, FilterOption } from '../../../shared/views/list-filters.js';
import { resourceFilters } from './resource-filters.js';

/** Стабильный извлекатель значений атрибутов ресурса/брони для мемоизации фильтров. */
const resourceCustomFieldValuesOf = (item: unknown): CustomFieldValues =>
  customFieldValuesOf((item ?? {}) as { customFields?: CustomFieldValues });

/**
 * Полный реестр фильтров «Календарь → Ресурсы» (#1319):
 * базовые поля каталога + все поля `BOOKING_FILTER_EVAL_SPEC` + атрибуты `resource` (`cf.*`).
 */
export function useResourceFilterDefs(input: {
  types: readonly ResourceType[];
  resources: readonly Resource[];
  showDriverPreset: boolean;
}): FilterFieldDef<unknown>[] {
  const t = ui.calendar.resources;
  const { data: users } = useActiveUsersList();
  const cfDefs = useCustomFieldFilterDefs<unknown>('resource', resourceCustomFieldValuesOf);

  return useMemo(() => {
    const base = resourceFilters({
      types: input.types,
      resources: input.resources,
      showDriverPreset: input.showDriverPreset,
    });
    const hasOwner = base.some((d) => d.id === 'ownerUserId');
    const people: FilterOption[] = (users?.items ?? []).map((u) => ({
      value: u.id,
      label: u.displayName,
      avatarUrl: u.avatarUrl ?? null,
    }));
    const resourceOptions: FilterOption[] = input.resources
      .filter((r) => r.archivedAt === null)
      .map((r) => ({ value: r.id, label: r.name }));

    const extra: FilterFieldDef<unknown>[] = [
      {
        id: 'holderUserId',
        label: listSystemFieldLabel('resource_booking', 'holderUserId'),
        type: 'person',
        defaultVisible: true,
        options: people,
        match: () => true,
      },
      ...(!hasOwner
        ? [
            {
              id: 'ownerUserId',
              label: listSystemFieldLabel('resource_booking', 'ownerUserId'),
              type: 'person' as const,
              options: people,
              match: () => true,
            },
          ]
        : []),
      {
        id: 'resourceId',
        label: listSystemFieldLabel('resource_booking', 'resourceId'),
        type: 'select',
        options: resourceOptions,
        match: () => true,
      },
      {
        id: 'title',
        label: listSystemFieldLabel('resource_booking', 'title'),
        type: 'text',
        match: () => true,
      },
      {
        id: 'resourceStatus',
        label: listSystemFieldLabel('resource_booking', 'resourceStatus'),
        type: 'select',
        options: [
          { value: 'available', label: t.statusAvailable },
          { value: 'maintenance', label: t.statusMaintenance },
        ],
        match: () => true,
      },
      {
        id: 'openEnded',
        label: listSystemFieldLabel('resource_booking', 'openEnded'),
        type: 'select',
        booleanValue: true,
        options: [
          { value: 'true', label: ui.customFields.value.yes },
          { value: 'false', label: ui.customFields.value.no },
        ],
        match: () => true,
      },
      {
        id: 'linkedToMeeting',
        label: listSystemFieldLabel('resource_booking', 'linkedToMeeting'),
        type: 'select',
        booleanValue: true,
        options: [
          { value: 'true', label: ui.customFields.value.yes },
          { value: 'false', label: ui.customFields.value.no },
        ],
        match: () => true,
      },
    ];

    return [...base, ...extra, ...cfDefs];
  }, [
    cfDefs,
    input.types,
    input.resources,
    input.showDriverPreset,
    t.statusAvailable,
    t.statusMaintenance,
    users,
  ]);
}
