import {
  getLayoutFallbackQuery,
  ui,
  type FilterGroup,
  type FilterRule,
  type Resource,
  type ResourceBooking,
  type ResourceType,
} from '@nodus/contracts';

import { coerceBooleanFilterTree } from '../../../shared/views/coerce-boolean-filter-tree.js';
import { isDeactivatedUser } from '../../../shared/ui/user-deactivated-badge.js';
import type {
  FilterFieldDef,
  FilterOption,
  FilterState,
} from '../../../shared/views/list-filters.js';
import type { FilterPreset } from '../../../shared/views/use-list-toolbar.js';
import type { ResourcePreset } from './calendar-view-state.js';

/** Идентификатор списка ресурсов для хранения пресетов в `useFilterWorkspace`. */
export const RESOURCE_LIST = 'calendar.resources';

/** Базовые видимые поля быстрого поповера «Календарь → Ресурсы» (#1319). */
export const RESOURCE_DEFAULT_VISIBLE_FIELDS: readonly string[] = [
  'typeId',
  'scope',
  'status',
  'ownerUserId',
  'holderUserId',
];

/** Служебный ключ пресета `scope` передаётся отдельным query-параметром, не через `filterTree`. */
export const RESOURCE_EXCLUDE_FROM_SERVER_TREE: ReadonlySet<string> = new Set(['scope']);

/** Булевые поля `BOOKING_FILTER_EVAL_SPEC` (для приведения `'true'`/`'false'` → boolean). */
export const RESOURCE_BOOLEAN_FIELDS: ReadonlySet<string> = new Set([
  'openEnded',
  'linkedToMeeting',
]);

/** Преобразует `status = 'open_ended'` в `openEnded = true` и приводит булевые значения для сервера. */
export function normalizeResourceFilterTree(
  tree: FilterGroup | null | undefined,
): FilterGroup | null {
  const coerced = coerceBooleanFilterTree(tree, RESOURCE_BOOLEAN_FIELDS);
  if (!coerced) return null;
  const mapRule = (rule: FilterRule): FilterRule => {
    if (rule.field === 'status' && rule.value === 'open_ended') {
      return {
        kind: 'rule',
        field: 'openEnded',
        op: rule.op === 'ne' ? 'ne' : 'eq',
        value: true,
      };
    }
    return rule;
  };
  return {
    ...coerced,
    items: coerced.items.map((item) =>
      item.kind === 'rule' ? mapRule(item) : { ...item, items: item.items.map(mapRule) },
    ),
  };
}

/** Допустимые значения фильтра статуса брони в «Календарь → Ресурсы». */
export type ResourceBookingStatusFilter = 'confirmed' | 'pending' | 'open_ended';

/** Встроенные пресеты левой колонки панели фильтра ресурсов. */
export function resourcePresets(showDriverPreset: boolean): FilterPreset[] {
  const t = ui.calendar.resources;
  const list: FilterPreset[] = [
    { id: 'all', name: t.presetAll, state: {} },
    { id: 'my_bookings', name: t.presetMyBookings, state: { scope: 'my_bookings' } },
  ];
  if (showDriverPreset) {
    list.push({ id: 'my_trips', name: t.presetMyTrips, state: { scope: 'my_trips' } });
  }
  return list;
}

/** Извлекает типизированные значения фильтров ресурсов из `FilterState`. */
export function parseResourceFilterState(filters: FilterState): {
  typeId: string | null;
  preset: ResourcePreset;
  status: ResourceBookingStatusFilter | null;
  ownerUserId: string | null;
} {
  const typeId = typeof filters.typeId === 'string' && filters.typeId ? filters.typeId : null;
  const preset: ResourcePreset =
    filters.scope === 'my_bookings' || filters.scope === 'my_trips' ? filters.scope : 'all';
  const status: ResourceBookingStatusFilter | null =
    filters.status === 'confirmed' ||
    filters.status === 'pending' ||
    filters.status === 'open_ended'
      ? filters.status
      : null;
  const ownerUserId =
    typeof filters.ownerUserId === 'string' && filters.ownerUserId ? filters.ownerUserId : null;
  return { typeId, preset, status, ownerUserId };
}

/** Собирает определения полей панели фильтра вкладки «Календарь → Ресурсы». */
export function resourceFilters(input: {
  types: readonly ResourceType[];
  resources: readonly Resource[];
  showDriverPreset: boolean;
}): FilterFieldDef<unknown>[] {
  const t = ui.calendar.resources;
  const activeTypes = input.types.filter((item) => item.archivedAt === null);

  const scopeOptions: FilterOption[] = [{ value: 'my_bookings', label: t.presetMyBookings }];
  if (input.showDriverPreset) {
    scopeOptions.push({ value: 'my_trips', label: t.presetMyTrips });
  }

  const ownerMap = new Map<string, FilterOption>();
  for (const res of input.resources) {
    if (res.owner && !isDeactivatedUser(res.owner) && !ownerMap.has(res.owner.id)) {
      ownerMap.set(res.owner.id, {
        value: res.owner.id,
        label: res.owner.displayName,
        avatarUrl: res.owner.avatarUrl,
      });
    }
  }
  const ownerOptions = [...ownerMap.values()].sort((a, b) => a.label.localeCompare(b.label, 'ru'));

  const defs: FilterFieldDef<unknown>[] = [
    {
      id: 'typeId',
      label: t.typeMenu,
      type: 'select',
      options: activeTypes.map((type) => ({ value: type.id, label: type.name })),
      match: () => true,
    },
    {
      id: 'scope',
      label: t.filterScope,
      type: 'select',
      simpleOnly: true,
      options: scopeOptions,
      match: () => true,
    },
    {
      id: 'status',
      label: t.filterStatus,
      type: 'select',
      options: [
        { value: 'confirmed', label: t.legendConfirmed },
        { value: 'pending', label: t.legendPending },
        { value: 'open_ended', label: t.openEndedBadge },
      ],
      match: () => true,
    },
  ];

  if (ownerOptions.length > 0) {
    defs.push({
      id: 'ownerUserId',
      label: t.filterOwner,
      type: 'person',
      options: ownerOptions,
      match: () => true,
    });
  }
  return defs;
}

/** Проверяет совпадение брони с выбранным фильтром статуса. */
function bookingMatchesStatus(
  booking: ResourceBooking,
  status: ResourceBookingStatusFilter | null,
): boolean {
  if (!status) return true;
  if (status === 'open_ended') return booking.endsAt === null && booking.status === 'confirmed';
  return booking.status === status;
}

/** Проверяет совпадение брони со строкой поиска (без утечки скрытых полей при `detailsHidden`). */
function bookingMatchesQuery(booking: ResourceBooking, q: string): boolean {
  if (booking.resourceName.toLowerCase().includes(q)) return true;
  if (booking.holder.displayName.toLowerCase().includes(q)) return true;
  if (booking.linkedChildBooking?.resourceName.toLowerCase().includes(q)) return true;
  if (!booking.detailsHidden) {
    if (booking.title?.toLowerCase().includes(q)) return true;
    if (booking.comment?.toLowerCase().includes(q)) return true;
  }
  return false;
}

/** Проверяет совпадение ресурса со строкой поиска (название, подпись, описание, ответственный, тип). */
function resourceMatchesQuery(
  resource: Resource,
  typeName: string | undefined,
  q: string,
): boolean {
  if (resource.name.toLowerCase().includes(q)) return true;
  if (resource.subtitle?.toLowerCase().includes(q)) return true;
  if (resource.description?.toLowerCase().includes(q)) return true;
  if (resource.owner?.displayName.toLowerCase().includes(q)) return true;
  if (typeName?.toLowerCase().includes(q)) return true;
  return false;
}

/** Фильтрует уже суженные списки ресурсов и броней по поисковой строке в нижнем регистре. */
function applyTextSearch(
  resources: Resource[],
  bookings: ResourceBooking[],
  typeNames: ReadonlyMap<string, string>,
  qLower: string,
): { resources: Resource[]; bookings: ResourceBooking[] } {
  const matchedResourceIds = new Set(
    resources
      .filter((res) => resourceMatchesQuery(res, typeNames.get(res.typeId), qLower))
      .map((r) => r.id),
  );
  const matchedBookings: ResourceBooking[] = [];
  const resourceIdsWithMatchedBookings = new Set<string>();
  for (const b of bookings) {
    if (matchedResourceIds.has(b.resourceId) || bookingMatchesQuery(b, qLower)) {
      matchedBookings.push(b);
      resourceIdsWithMatchedBookings.add(b.resourceId);
    }
  }
  return {
    resources: resources.filter(
      (r) => matchedResourceIds.has(r.id) || resourceIdsWithMatchedBookings.has(r.id),
    ),
    bookings: matchedBookings,
  };
}

/**
 * Применяет локальные фильтры и текстовый поиск к каталогу ресурсов и броням (#1495, #1807):
 * - учитывает ответственного (`ownerUserId`) и статус брони (`confirmed`/`pending`/`open_ended`);
 * - ищет без регистра и по ресурсам, и по открытым полям броней (строго уважая `detailsHidden`),
 *   с автосменой раскладки клавиатуры при пустом прямом результате;
 * - при активном фильтре статуса скрывает пустые ресурсы без подходящих броней.
 */
export function filterResourcesAndBookings(input: {
  types: readonly ResourceType[];
  resources: readonly Resource[];
  bookings: readonly ResourceBooking[];
  query: string;
  typeId: string | null;
  status: ResourceBookingStatusFilter | null;
  ownerUserId: string | null;
  hideEmptyResources?: boolean;
}): {
  resources: Resource[];
  bookings: ResourceBooking[];
} {
  const trimmed = input.query.trim();
  const typeNames = new Map(input.types.map((t) => [t.id, t.name]));

  // 1. Сужаем ресурсы по типу и ответственному.
  let resources = input.resources.filter((res) => {
    if (input.typeId && res.typeId !== input.typeId) return false;
    if (input.ownerUserId && res.ownerUserId !== input.ownerUserId) return false;
    return true;
  });
  const allowedResourceIds = new Set(resources.map((r) => r.id));

  // 2. Сужаем брони до допустимых ресурсов и выбранного статуса.
  const bookings = input.bookings.filter(
    (b) => allowedResourceIds.has(b.resourceId) && bookingMatchesStatus(b, input.status),
  );

  // 3. При фильтре статуса или серверном фильтре броней оставляем ресурсы с подходящими бронями.
  if (input.status || input.hideEmptyResources) {
    const withBookingIds = new Set(bookings.map((b) => b.resourceId));
    resources = resources.filter((r) => withBookingIds.has(r.id));
  }

  // 4. При текстовом поиске оставляем совпавшие ресурсы (со всеми их бронями)
  //    и ресурсы с совпавшими бронями (только с совпавшими бронями); при 0 совпадениях — fallback по раскладке.
  if (trimmed) {
    const direct = applyTextSearch(resources, bookings, typeNames, trimmed.toLowerCase());
    if (direct.resources.length > 0 || direct.bookings.length > 0) return direct;
    const fallback = getLayoutFallbackQuery(trimmed);
    if (fallback) return applyTextSearch(resources, bookings, typeNames, fallback.toLowerCase());
    return direct;
  }

  return { resources, bookings };
}
