import {
  isActorToken,
  matchesWithLayout,
  ui,
  type LetterListItem,
  type LetterListPreset,
} from '@nodus/contracts';

import { isFilterConditionValue, type FilterValue } from './list-filters.js';
import type { FilterPreset } from './use-list-toolbar.js';

/** 5 базовых видимых полей быстрого поповера Писем по умолчанию (#1319). */
export const LETTER_DEFAULT_VISIBLE_FIELDS: readonly string[] = [
  'stage',
  'correspondent',
  'assignee',
  'deadline',
  'regDate',
];

/** Служебные/клиентские ключи фильтра Писем, которые не уходят в `filterTree`. */
export const LETTER_EXCLUDE_FROM_SERVER_TREE: ReadonlySet<string> = new Set([
  'preset',
  'mine',
  'overdue',
  'portfolio',
  'confidential',
]);

/** Поисковая строка письма для локального поиска (вкладка «Письма» контрагента). */
export const letterSearchText = (letter: LetterListItem) =>
  [letter.regNumber, letter.subject, letter.theirNumber, letter.counterparty?.name]
    .filter(Boolean)
    .join(' ');

/** Встроенные пресеты списков писем для карточек контрагента/проекта. */
export const letterBuiltinPresets: FilterPreset[] = [
  { id: 'mine', name: ui.letters.list.presetMine, state: { mine: 'yes' } },
  { id: 'overdue', name: ui.letters.list.presetOverdue, state: { overdue: 'yes' } },
];

/** Подписи серверных пресетов журналов писем для чипов фильтра. */
export const LETTER_PRESET_LABELS: Record<LetterListPreset, string> = {
  action_required: ui.letters.journals.presetActionRequired,
  unanswered: ui.letters.journals.presetUnanswered,
  awaiting_my_close: ui.letters.journals.presetAwaitingMyClose,
  mine: ui.letters.list.presetMine,
  overdue: ui.letters.list.presetOverdue,
  confidential: ui.letters.journals.presetConfidential,
  closed_unregistered: ui.letters.journals.filterClosedUnregistered,
};

/** Клиентское сопоставление селекта / ссылки (строка, список, empty/not_empty). */
export function matchLetterSelect(
  rawId: string | null | undefined,
  value: FilterValue,
  rawName?: string | null,
): boolean {
  if (value === undefined) return true;
  if (isFilterConditionValue(value)) {
    if (value.op === 'empty') return !rawId;
    if (value.op === 'not_empty') return Boolean(rawId);
    if (Array.isArray(value.value)) {
      const ids = value.value as readonly string[];
      const hit = Boolean(rawId && ids.includes(rawId));
      return value.op === 'not_in' ? !hit : hit;
    }
    const target = typeof value.value === 'string' ? value.value : '';
    const eq = rawId === target || (Boolean(rawName) && rawName === target);
    return value.op === 'ne' ? !eq : eq;
  }
  return rawId === value || (Boolean(rawName) && rawName === value);
}

/** Клиентское сопоставление поля-сотрудника (включая `ActorToken`). */
export function matchLetterPerson(
  userId: string | null | undefined,
  value: FilterValue,
  meId?: string,
): boolean {
  if (value === undefined) return true;
  if (isFilterConditionValue(value)) {
    if (value.op === 'empty') return !userId;
    if (value.op === 'not_empty') return Boolean(userId);
    const list = Array.isArray(value.value) ? value.value : value.value ? [value.value] : [];
    const hit = list.some((item) => {
      if (isActorToken(item)) {
        if (item.kind === 'me') return Boolean(meId && userId === meId);
        return item.kind === 'user' && userId === item.id;
      }
      return userId === String(item);
    });
    return value.op === 'ne' || value.op === 'not_in' ? !hit : hit;
  }
  return userId === (value === 'me' ? meId : value);
}

/** Клиентское сопоставление даты по ISO-дню (`YYYY-MM-DD`). */
export function matchLetterDay(day: string | null | undefined, value: FilterValue): boolean {
  if (value === undefined) return true;
  if (isFilterConditionValue(value)) {
    if (value.op === 'empty') return !day;
    if (value.op === 'not_empty') return Boolean(day);
    if (value.op !== 'between' || typeof value.value !== 'object' || value.value === null)
      return true;
    const range = value.value as { from?: string; to?: string };
    if (!day) return false;
    return (!range.from || day >= range.from) && (!range.to || day <= range.to);
  }
  if (typeof value !== 'object') return true;
  if (!day) return false;
  return (!value.from || day >= value.from) && (!value.to || day <= value.to);
}

/** Клиентское сопоставление текстового поля (с автосменой раскладки для `contains`, #1807). */
export function matchLetterText(raw: string | null | undefined, value: FilterValue): boolean {
  if (value === undefined) return true;
  const text = (raw ?? '').toLowerCase();
  if (isFilterConditionValue(value)) {
    if (value.op === 'empty') return text.length === 0;
    if (value.op === 'not_empty') return text.length > 0;
    const rawNeedle = typeof value.value === 'string' ? value.value : '';
    const needle = rawNeedle.toLowerCase();
    if (value.op === 'eq') return text === needle;
    if (value.op === 'ne') return text !== needle;
    if (value.op === 'not_contains') return !text.includes(needle);
    return matchesWithLayout(text, rawNeedle);
  }
  return typeof value === 'string' ? matchesWithLayout(text, value) : true;
}

/** Клиентское сопоставление числового диапазона. */
export function matchLetterNumber(num: number | null | undefined, value: FilterValue): boolean {
  if (value === undefined) return true;
  if (isFilterConditionValue(value)) {
    if (value.op === 'empty') return num === null || num === undefined;
    if (value.op === 'not_empty') return num !== null && num !== undefined;
    if (value.op !== 'between' || typeof value.value !== 'object' || value.value === null)
      return true;
    const r = value.value as { from?: number; to?: number };
    if (num === null || num === undefined) return false;
    return (r.from === undefined || num >= r.from) && (r.to === undefined || num <= r.to);
  }
  if (typeof value !== 'object') return true;
  if (num === null || num === undefined) return false;
  const r = value as { from?: number; to?: number };
  return (r.from === undefined || num >= r.from) && (r.to === undefined || num <= r.to);
}
