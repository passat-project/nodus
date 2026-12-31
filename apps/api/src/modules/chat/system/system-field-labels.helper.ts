import type { ModuleRef } from '@nestjs/core';
import {
  companyDate,
  DEFAULT_COMPANY_TIMEZONE,
  ui,
  type CustomFieldChange,
  type CustomFieldDefinition,
  type SystemFieldChangeItem,
} from '@nodus/contracts';

import type { UserProfileReader } from '../../../core/ports/user-profile.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../custom-fields/ports/custom-field-registry.port.js';

/** Максимальное число имён в одной системной строке до «и ещё N». */
export const SYSTEM_MAX_INLINE_NAMES = 3;
/** Максимальная длина отрывка текста/названия в системной строке. */
const MAX_VALUE_LEN = 80;
/** Форматтер «ДД.ММ.ГГГГ ЧЧ:ММ» в часовом поясе компании (год выводится только при отличии от текущего, #2078). */
const DATE_TIME_FMT = new Intl.DateTimeFormat('ru-RU', {
  timeZone: DEFAULT_COMPANY_TIMEZONE,
  year: 'numeric',
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});
/** Форматтер «ДД.ММ.ГГГГ» в часовом поясе компании. */
const DATE_ONLY_FMT = new Intl.DateTimeFormat('ru-RU', {
  timeZone: DEFAULT_COMPANY_TIMEZONE,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

/** Безопасные примитивные типы кастомных полей, чьи значения можно печатать в логе без утечки ACL (ADR-0050). */
const SAFE_VALUE_FIELD_TYPES = new Set([
  'text',
  'long_text',
  'number',
  'money',
  'date',
  'datetime',
  'duration',
  'bool',
  'counter',
  'link',
]);

/** Проверка, похожа ли строка на UUID (чтобы не печатать сырые id справочников/сущностей). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Обрезает строку до `max` символов с многоточием. */
export function truncateInline(value: string, max = MAX_VALUE_LEN): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1)}…`;
}

/** Приводит ФИО («Фамилия Имя Отчество») к короткой форме «Имя Фамилия» (без отчества). */
export function shortUserName(displayName: string): string {
  const parts = displayName.trim().split(/\s+/);
  if (parts.length < 3) return displayName.trim();
  return `${parts[1]} ${parts[0]}`;
}

/** Загружает короткие имена пользователей с ограничением `SYSTEM_MAX_INLINE_NAMES` + `extraCount`. */
export async function resolveInlineUserNames(
  userProfiles: UserProfileReader,
  userIds: readonly string[],
): Promise<{ userNames: string[]; extraCount?: number }> {
  const unique = [...new Set(userIds.filter(Boolean))];
  if (unique.length === 0) return { userNames: [] };
  const visible = unique.slice(0, SYSTEM_MAX_INLINE_NAMES);
  const refs = await userProfiles.findRefs(visible);
  const byId = new Map(refs.map((r) => [r.id, shortUserName(r.displayName)]));
  const userNames = visible.map((id) => byId.get(id) ?? 'Сотрудник');
  const extraCount = unique.length - visible.length;
  return extraCount > 0 ? { userNames, extraCount } : { userNames };
}

/** Форматирует ISO-дату/время в «ДД.ММ ЧЧ:ММ» (текущий год), «ДД.ММ.ГГГГ ЧЧ:ММ» (другой год, #2078) или «ДД.ММ.ГГГГ» (без времени). */
export function formatSystemIsoDate(
  iso: string | null | undefined,
  withTime = true,
  now: Date = new Date(),
): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  if (!withTime || /^\d{4}-\d{2}-\d{2}$/.test(iso.trim())) {
    return DATE_ONLY_FMT.format(date);
  }
  const parts = DATE_TIME_FMT.formatToParts(date);
  const pick = (t: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === t)?.value ?? '';
  const year = pick('year');
  const nowYear = companyDate(now, DEFAULT_COMPANY_TIMEZONE).slice(0, 4);
  const datePart =
    year !== nowYear
      ? `${pick('day')}.${pick('month')}.${year}`
      : `${pick('day')}.${pick('month')}`;
  return `${datePart} ${pick('hour')}:${pick('minute')}`;
}

/** Переводит системный код приоритета задачи в русскую подпись из i18n. */
export function formatTaskPriorityLabel(priority: string | undefined): string | undefined {
  if (!priority) return undefined;
  const map = ui.tasks.priority as Record<string, string>;
  return map[priority] ?? priority;
}

/** Переводит системный код видимости проекта в русскую подпись. */
export function formatProjectVisibilityLabel(visibility: string | undefined): string | undefined {
  if (!visibility) return undefined;
  const labels: Record<string, string> = {
    open: 'Открытый',
    closed: 'Закрытый',
    secret: 'Секретный',
  };
  return labels[visibility] ?? visibility;
}

/** Форматирует одно безопасное значение кастомного атрибута (при `null`/`undefined` → `null`). */
function formatSafeCustomValue(
  raw: unknown,
  def: CustomFieldDefinition | undefined,
): string | null {
  if (raw === null || raw === undefined) return null;
  const fieldType = def?.type;
  // Fail-closed: без подтверждённого безопасного типа значения не раскрываем (ADR-0050).
  if (!fieldType || !SAFE_VALUE_FIELD_TYPES.has(fieldType)) return null;
  if (typeof raw === 'boolean') return raw ? 'Да' : 'Нет';
  if (typeof raw === 'number') {
    if (fieldType === 'duration') {
      const h = Math.floor(raw / 60);
      const m = raw % 60;
      return `${h}:${String(m).padStart(2, '0')}`;
    }
    return String(raw);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || UUID_RE.test(trimmed)) return null;
    if (fieldType === 'date' || fieldType === 'datetime') {
      return formatSystemIsoDate(trimmed, fieldType === 'datetime') ?? truncateInline(trimmed);
    }
    return truncateInline(trimmed);
  }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.amount === 'number' || typeof obj.amount === 'string') {
      const currency = typeof obj.currency === 'string' ? ` ${obj.currency}` : '';
      return truncateInline(`${obj.amount}${currency}`);
    }
    if (typeof obj.url === 'string') return truncateInline(obj.url);
    if (typeof obj.formatted === 'string') return truncateInline(obj.formatted);
  }
  return null;
}

/** Загружает определения кастомных полей лениво через `ModuleRef` (без циклического DI). */
async function loadCustomFieldDefinitions(
  moduleRef: ModuleRef | undefined,
  registryOverride?: CustomFieldRegistry,
): Promise<Map<string, CustomFieldDefinition>> {
  let registry = registryOverride;
  if (!registry && moduleRef) {
    try {
      registry = moduleRef.get<CustomFieldRegistry>(CUSTOM_FIELD_REGISTRY, { strict: false });
    } catch {
      registry = undefined;
    }
  }
  if (!registry) return new Map();
  try {
    const defs = await registry.definitions();
    return new Map(defs.map((d) => [d.id, d]));
  } catch {
    return new Map();
  }
}

/**
 * Преобразует `customFieldChanges` (из событий задач/проектов/папок) в список
 * `SystemFieldChangeItem` с человекочитаемыми названиями атрибутов.
 * Ссылочные атрибуты (`project`/`task`/`letter`/`counterparty`/`enum` и т. п.) выводятся
 * только по названию поля без раскрытия целевых записей (ADR-0050).
 */
export async function buildCustomFieldChangeItems(
  changes: readonly CustomFieldChange[] | undefined,
  deps: { moduleRef?: ModuleRef; registry?: CustomFieldRegistry },
): Promise<SystemFieldChangeItem[]> {
  if (!changes || changes.length === 0) return [];
  const defs = await loadCustomFieldDefinitions(deps.moduleRef, deps.registry);
  const items: SystemFieldChangeItem[] = [];
  for (const change of changes) {
    const def = defs.get(change.fieldId);
    const label = def?.name ?? 'Атрибут';
    // Fail-closed: если определение атрибута недоступно или тип ссылочный/enum, выводим только название.
    const isSafeValue = def !== undefined && SAFE_VALUE_FIELD_TYPES.has(def.type);
    if (!isSafeValue) {
      items.push({ label, source: 'custom_field' });
      continue;
    }
    const from = formatSafeCustomValue(change.from, def);
    const to = formatSafeCustomValue(change.to, def);
    items.push({
      label,
      ...(from !== null ? { from } : {}),
      ...(to !== null ? { to } : change.to === null ? { to: null } : {}),
      source: 'custom_field',
    });
  }
  return items;
}

/**
 * Разрешает названия кастомных атрибутов по их `fieldId` для `correspondence.letter_updated`,
 * где изменения приходят массивом `{ field: 'cf.<id>', from, to }`.
 */
export async function buildLetterCustomFieldItem(
  fieldId: string,
  fromRaw: unknown,
  toRaw: unknown,
  deps: { moduleRef?: ModuleRef; registry?: CustomFieldRegistry },
): Promise<SystemFieldChangeItem> {
  const [item] = await buildCustomFieldChangeItems(
    [{ fieldId, from: (fromRaw ?? null) as never, to: (toRaw ?? null) as never }],
    deps,
  );
  return item ?? { label: 'Атрибут', source: 'custom_field' };
}
