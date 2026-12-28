import { useMemo } from 'react';
import { listSystemFieldLabel, meetingRsvpSchema, ui } from '@nodus/contracts';

import { useActiveUsersList } from '../../../shared/api/users-list.js';
import { useResources } from '../../../shared/calendar/calendar-queries.js';
import type {
  FilterFieldDef,
  FilterOption,
  FilterState,
} from '../../../shared/views/list-filters.js';
import type { FilterPreset } from '../../../shared/views/use-list-toolbar.js';
import { DEFAULT_LAYERS, type Layer } from './meeting-calendar.js';

const t = ui.calendar.meetings;
export const MEETING_LIST = 'calendar.meetings';

/** Подсказка поиска встреч: на узком экране короткая, чтобы не обрезалась в поле. */
export function meetingSearchPlaceholder(canRead: boolean, narrow: boolean): string {
  return canRead && !narrow ? t.search : t.meetingSearch;
}

/** Базовые видимые поля поповера Календаря встреч: слои + организатор и мой ответ (#1319). */
export const MEETING_DEFAULT_VISIBLE_FIELDS: readonly string[] = [
  'mine',
  'company',
  'deadlines',
  'birthdays',
  'organizer',
  'rsvpStatus',
];

/** Булевые системные поля `MEETING_FILTER_EVAL_SPEC` (для приведения `'true'`/`'false'` → boolean). */
export const MEETING_BOOLEAN_FIELDS: ReadonlySet<string> = new Set(['repeating']);

/** Цветные маркеры слоёв календаря в панели фильтров — совпадают с тонами событий на сетке. */
const LAYER_DOT_CLASS: Record<Layer, string> = {
  mine: 'bg-primary',
  company: 'bg-chart-2',
  deadlines: 'bg-warning',
  birthdays: 'bg-chart-4',
};

export const meetingPresets: FilterPreset[] = [
  { id: 'standard', name: t.presets.standard, state: {} },
  { id: 'mine', name: t.presets.mine, state: { company: 'hide' } },
  { id: 'company', name: t.presets.company, state: { mine: 'hide' } },
  { id: 'all', name: t.presets.all, state: { deadlines: 'show', birthdays: 'show' } },
];

/** Пустой фильтр — свои и корпоративные встречи. Запросы дополнительных источников только по выбору. */
export function calendarLayers(filters: FilterState) {
  return {
    mine: filters.mine !== 'hide',
    company: filters.company !== 'hide',
    deadlines: filters.deadlines === 'show',
    birthdays: filters.birthdays === 'show',
  };
}

/** Описания слоёв календаря в панели фильтров: галочки в 1 клик с цветной легендой (#1495). */
export function meetingFilters(keys: Layer[]): FilterFieldDef<unknown>[] {
  return keys.map((id) => ({
    id,
    label: t[id],
    type: 'toggle',
    defaultChecked: DEFAULT_LAYERS[id],
    checkedValue: 'show',
    uncheckedValue: 'hide',
    dotClassName: LAYER_DOT_CLASS[id],
    options: [
      { value: 'show', label: t.show },
      { value: 'hide', label: t.hide },
    ],
    // Параметры уходят в запросы календаря; не фильтруем локально загруженную страницу.
    match: () => true,
  }));
}

/**
 * Полный реестр полей фильтра Календаря встреч (#1319):
 * 4 toggle-слоя (#1495) + системные поля из `MEETING_FILTER_EVAL_SPEC`
 * (`title`, `rsvpStatus`, `organizer`, `attendee`, `resource`, `visibility`, `repeating`).
 */
export function useMeetingFilterDefs(layers: Layer[]): FilterFieldDef<unknown>[] {
  const { data: users } = useActiveUsersList();
  const { data: resources } = useResources();

  return useMemo(() => {
    const people: FilterOption[] = (users?.items ?? []).map((u) => ({
      value: u.id,
      label: u.displayName,
      avatarUrl: u.avatarUrl ?? null,
    }));
    const resourceOptions: FilterOption[] = (resources ?? [])
      .filter((r) => r.archivedAt === null)
      .map((r) => ({ value: r.id, label: r.name }));

    return [
      ...meetingFilters(layers),
      {
        id: 'organizer',
        label: listSystemFieldLabel('meeting', 'organizer'),
        type: 'person',
        defaultVisible: true,
        options: people,
        match: () => true,
      },
      {
        id: 'rsvpStatus',
        label: listSystemFieldLabel('meeting', 'rsvpStatus'),
        type: 'select',
        defaultVisible: true,
        options: meetingRsvpSchema.options.map((status) => ({
          value: status,
          label: t.rsvp[status],
        })),
        match: () => true,
      },
      {
        id: 'attendee',
        label: listSystemFieldLabel('meeting', 'attendee'),
        type: 'person',
        options: people,
        match: () => true,
      },
      {
        id: 'title',
        label: listSystemFieldLabel('meeting', 'title'),
        type: 'text',
        match: () => true,
      },
      {
        id: 'resource',
        label: listSystemFieldLabel('meeting', 'resource'),
        type: 'select',
        options: resourceOptions,
        match: () => true,
      },
      {
        id: 'visibility',
        label: listSystemFieldLabel('meeting', 'visibility'),
        type: 'select',
        options: [
          { value: 'default', label: ui.calendar.admin.ruleDefault },
          { value: 'private', label: t.private },
        ],
        match: () => true,
      },
      {
        id: 'repeating',
        label: listSystemFieldLabel('meeting', 'repeating'),
        type: 'select',
        booleanValue: true,
        options: [
          { value: 'true', label: ui.customFields.value.yes },
          { value: 'false', label: ui.customFields.value.no },
        ],
        match: () => true,
      },
    ];
  }, [layers, resources, users]);
}
