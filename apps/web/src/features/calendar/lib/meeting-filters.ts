import { ui } from '@nodus/contracts';

import type { FilterFieldDef, FilterState } from '../../../shared/views/list-filters.js';
import type { FilterPreset } from '../../../shared/views/use-list-toolbar.js';
import { DEFAULT_LAYERS, type Layer } from './meeting-calendar.js';

const t = ui.calendar.meetings;
export const MEETING_LIST = 'calendar.meetings';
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

export function meetingFilters(keys: Layer[]): FilterFieldDef<unknown>[] {
  return keys.map((id) => ({
    id,
    label: t[id],
    type: 'select',
    placeholder: DEFAULT_LAYERS[id] ? t.show : t.hide,
    options: [
      { value: 'show', label: t.show },
      { value: 'hide', label: t.hide },
    ],
    // Параметры уходят в запросы календаря; не фильтруем локально загруженную страницу.
    match: () => true,
  }));
}
