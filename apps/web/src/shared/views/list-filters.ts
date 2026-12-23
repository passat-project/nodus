import {
  filterWithLayoutFallback,
  filtersStrings,
  isActorToken,
  type ActorToken,
  type FilterOp,
  type RelativeDateValue,
} from '@nodus/contracts';

/**
 * Типы, предикаты и подписи полей фильтров списков (#435, #1319).
 * Поддерживает как классические плоские значения (`string`, `DateRangeValue`, `NumberRangeValue`),
 * так и расширенные условия с оператором (`FilterConditionValue`: `op`, `ActorToken[]`,
 * `RelativeDateValue`, мультивыбор `string[]`, поля-ссылки `entityRef`).
 */

/** Диапазон дат ISO (`YYYY-MM-DD`). */
export type DateRangeValue = { from?: string; to?: string };
/** Диапазон чисел/минут. */
export type NumberRangeValue = { from?: number; to?: number };

/** Условие с явным оператором для компактного поповера (#1319). */
export interface FilterConditionValue {
  __cond: true;
  op: FilterOp;
  value?:
    | string
    | number
    | boolean
    | DateRangeValue
    | NumberRangeValue
    | RelativeDateValue
    | readonly string[]
    | readonly ActorToken[];
  /** Кэшированные подписи выбранных сущностей/субъектов для чипов. */
  labels?: Readonly<Record<string, string>>;
}

/** Значение одного поля фильтра в `FilterState`. */
export type FilterValue =
  string | DateRangeValue | NumberRangeValue | FilterConditionValue | undefined;

export type FilterState = Record<string, FilterValue>;

/** Проверяет, является ли значение расширенным условием `FilterConditionValue`. */
export function isFilterConditionValue(value: FilterValue): value is FilterConditionValue {
  return (
    typeof value === 'object' &&
    value !== null &&
    '__cond' in value &&
    (value as FilterConditionValue).__cond === true
  );
}

/** Тип ссылочной сущности для `type: 'entityRef'` (кастомные поля-ссылки, #1319 Р7). */
export type EntityRefFilterKind = 'counterparty' | 'task' | 'letter' | 'node' | 'registry_row';

export interface FilterOption {
  value: string;
  label: string;
  /** Аватар для person-опций. */
  avatarUrl?: string | null;
  /** Группа для каскадного выбора (например, тип задачи для статусов маршрутов, #1319). */
  group?: string;
  /** Короткая подпись элемента внутри группы (без повторения имени группы). */
  shortLabel?: string;
}

export type FilterFieldType =
  'select' | 'person' | 'dateRange' | 'text' | 'numberRange' | 'toggle' | 'entityRef';

/** Поле фильтра сущности: контрол, тип, опции и клиентский fallback-матчер. */
export interface FilterFieldDef<T> {
  id: string;
  label: string;
  type: FilterFieldType;
  /** Ссылочная сущность для `type: 'entityRef'`. */
  refKind?: EntityRefFilterKind;
  /** Id связанного реестра (для `refKind === 'registry_row'`). */
  refRegistryId?: string;
  /** Значение хранится в серверном `FilterGroup` как `boolean` (`true`/`false`), а в UI-селекте — `'true'`/`'false'`. */
  booleanValue?: boolean;
  /** Варианты для select/person/toggle. */
  options?: FilterOption[];
  /** Плейсхолдер для text/select. */
  placeholder?: string;
  /** Значение галочки по умолчанию для `type: 'toggle'`. */
  defaultChecked?: boolean;
  checkedValue?: string;
  uncheckedValue?: string;
  /** Цветная точка-индикатор слоя рядом с подписью `type: 'toggle'`. */
  dotClassName?: string;
  /** Заголовок группы в панели фильтра / «+ Добавить поле». */
  group?: string;
  /** Диапазон чисел в «ч:мм» (продолжительность кастомного поля). */
  numberFormat?: 'duration';
  /** Входит ли поле в стартовые 4–5 полей панели по умолчанию (#1319). */
  defaultVisible?: boolean;
  /** Скрытое служебное поле (участвует в чипах/пресетах, не выводится в панель). */
  hidden?: boolean;
  /** Простой query-фильтр без выбора оператора (`ne`/`empty`/`not_empty`) в поповере. */
  simpleOnly?: boolean;
  /** Клиентский fallback-предикат совпадения. */
  match: (item: T, value: FilterValue) => boolean;
}

/** Фильтр «активен» (влияет на список и считается в бейдже/чипах). */
export function isActiveFilter(value: FilterValue): boolean {
  if (value === undefined || value === '') return false;
  if (isFilterConditionValue(value)) {
    if (value.op === 'empty' || value.op === 'not_empty') return true;
    const v = value.value;
    if (v === undefined || v === '') return false;
    if (Array.isArray(v)) return v.length > 0;
    if (typeof v === 'object' && v !== null) {
      if ('preset' in v) return true;
      if ('kind' in v) return true;
      const range = v as { from?: unknown; to?: unknown };
      return range.from !== undefined || range.to !== undefined;
    }
    return true;
  }
  if (typeof value === 'object') return value.from !== undefined || value.to !== undefined;
  return true;
}

/** Преобразует ISO-день `YYYY-MM-DD` в привычный русский формат `DD.MM.YYYY` для чипов. */
function formatChipDay(raw: unknown): string {
  if (typeof raw !== 'string' || !raw) return '…';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : raw;
}

/** Человекочитаемое значение активного фильтра — для чипа в строке поиска. */
export function filterValueLabel<T>(
  def: FilterFieldDef<T>,
  value: FilterValue,
  actorLabels?: Readonly<Record<string, string>>,
): string {
  if (value === undefined) return '';
  if (isFilterConditionValue(value)) {
    return conditionValueLabel(def, value, actorLabels);
  }
  if (typeof value === 'object') {
    if ('from' in value || 'to' in value) {
      const format = (n: number | undefined) =>
        n === undefined ? '…' : def.numberFormat === 'duration' ? formatMinutes(n) : String(n);
      const isNumber = def.type === 'numberRange';
      const from = isNumber ? format(value.from as number | undefined) : formatChipDay(value.from);
      const to = isNumber ? format(value.to as number | undefined) : formatChipDay(value.to);
      return `${from} — ${to}`;
    }
  }
  return def.options?.find((o) => o.value === value)?.label ?? String(value);
}

/** Объединяет кэшированные подписи условия, догруженные справочники и опции поля `person`. */
function mergeActorTokenLabels<T>(
  def: FilterFieldDef<T>,
  condLabels?: Readonly<Record<string, string>>,
  actorLabels?: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> | undefined {
  const hasActorLabels = Boolean(actorLabels && Object.keys(actorLabels).length > 0);
  const hasPersonOptions = def.type === 'person' && Boolean(def.options && def.options.length > 0);
  if (!hasActorLabels && !hasPersonOptions) return condLabels;
  const merged: Record<string, string> = {};
  if (hasPersonOptions && def.options) {
    // Запасной словарь имён из опций поля `person` на случай, если справочники ещё не загрузились.
    for (const opt of def.options) merged[`user:${opt.value}`] = opt.label;
  }
  if (condLabels) Object.assign(merged, condLabels);
  if (actorLabels) Object.assign(merged, actorLabels);
  return merged;
}

/** Подпись расширенного условия с оператором для чипа. */
function conditionValueLabel<T>(
  def: FilterFieldDef<T>,
  cond: FilterConditionValue,
  actorLabels?: Readonly<Record<string, string>>,
): string {
  const shortOp = filtersStrings.shortOperators[cond.op];
  if (cond.op === 'empty' || cond.op === 'not_empty') {
    return filtersStrings.operators[cond.op];
  }
  const v = cond.value;
  if (cond.op === 'date_relative' && typeof v === 'object' && v !== null && 'preset' in v) {
    const rel = v as RelativeDateValue;
    if (rel.preset === 'last_n_days') return filtersStrings.panel.lastDaysChip(rel.days ?? 1);
    if (rel.preset === 'next_n_days') return filtersStrings.panel.nextDaysChip(rel.days ?? 1);
    return filtersStrings.relativeDates[rel.preset];
  }
  if (Array.isArray(v)) {
    const mergedLabels = v.some(isActorToken)
      ? mergeActorTokenLabels(def, cond.labels, actorLabels)
      : cond.labels;
    const names = v.map((el) => {
      if (isActorToken(el)) return actorTokenChipText(el, mergedLabels);
      const str = String(el);
      return cond.labels?.[str] ?? def.options?.find((o) => o.value === str)?.label ?? str;
    });
    const joined = names.length <= 2 ? names.join(', ') : `${names[0]}, +${names.length - 1}`;
    return cond.op === 'not_in' ? `${shortOp}: ${joined}` : joined;
  }
  if (typeof v === 'object' && v !== null && ('from' in v || 'to' in v)) {
    const r = v as { from?: string | number; to?: string | number };
    const from = def.type === 'dateRange' ? formatChipDay(r.from) : (r.from ?? '…');
    const to = def.type === 'dateRange' ? formatChipDay(r.to) : (r.to ?? '…');
    return `${from} — ${to}`;
  }
  if (isActorToken(v)) {
    const mergedLabels = mergeActorTokenLabels(def, cond.labels, actorLabels);
    const label = actorTokenChipText(v, mergedLabels);
    return cond.op === 'ne' ? `${shortOp} ${label}` : label;
  }
  const rawStr =
    def.type === 'dateRange'
      ? formatChipDay(v)
      : (cond.labels?.[String(v)] ??
        def.options?.find((o) => o.value === String(v))?.label ??
        String(v ?? ''));
  if (cond.op === 'eq' || cond.op === 'contains') return rawStr;
  return `${shortOp} ${rawStr}`;
}

/** Короткая человекочитаемая подпись `ActorToken` для чипов. */
export function actorTokenChipText(
  token: ActorToken,
  labels?: Readonly<Record<string, string>>,
): string {
  const s = filtersStrings.subjectPicker;
  switch (token.kind) {
    case 'me':
      return s.currentUserMe;
    case 'user':
      return labels?.[`user:${token.id}`] ?? labels?.[token.id] ?? token.id.slice(0, 8);
    case 'department': {
      const name = labels?.[`dept:${token.id}`] ?? labels?.[token.id] ?? token.id.slice(0, 8);
      return token.includeSubdepartments
        ? `${s.departmentPrefix} ${name} ${s.departmentWithSubsSuffix}`
        : `${s.departmentPrefix} ${name}`;
    }
    case 'department_head': {
      const name = labels?.[`head:${token.id}`] ?? labels?.[token.id] ?? token.id.slice(0, 8);
      return `${s.headPrefix} ${name}`;
    }
    case 'role': {
      const name = labels?.[`role:${token.id}`] ?? labels?.[token.id] ?? token.id.slice(0, 8);
      return `${s.rolePrefix} ${name}`;
    }
  }
}

function formatMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  return `${hours}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Универсальная клиентская фильтрация (используется в моках и таблицах; поддерживает автосмену раскладки #1807). */
export function applyListFilters<T>(
  items: readonly T[],
  defs: readonly FilterFieldDef<T>[],
  state: FilterState,
  query: string,
  searchText?: (item: T) => string,
): T[] {
  const active = defs.filter((d) => isActiveFilter(state[d.id]));
  const byDefs =
    active.length > 0
      ? items.filter((item) => active.every((d) => d.match(item, state[d.id])))
      : [...items];
  const trimmed = query.trim();
  if (!trimmed || !searchText) return byDefs;
  return filterWithLayoutFallback(byDefs, trimmed, (item, q) =>
    searchText(item).toLowerCase().includes(q),
  );
}

/** Число активных фильтров. */
export function activeFiltersCount<T>(
  defs: readonly FilterFieldDef<T>[],
  state: FilterState,
): number {
  return defs.filter((d) => isActiveFilter(state[d.id])).length;
}

/** Связка «активный фильтр списка» — проп в списки/канбаны потребителей. */
export interface ActiveListFilter<T> {
  defs: readonly FilterFieldDef<T>[];
  state: FilterState;
  query: string;
  searchText?: (item: T) => string;
}

export function isFilteringActive<T>(filter: ActiveListFilter<T> | undefined): boolean {
  if (!filter) return false;
  return filter.query.trim() !== '' || activeFiltersCount(filter.defs, filter.state) > 0;
}

/** Сравнение двух `FilterState` по активным значениям (для подсветки активного пресета). */
export function sameFilterState(a: FilterState, b: FilterState): boolean {
  const keysOf = (s: FilterState) => Object.keys(s).filter((k) => isActiveFilter(s[k]));
  const aKeys = keysOf(a);
  const bKeys = keysOf(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k]));
}
