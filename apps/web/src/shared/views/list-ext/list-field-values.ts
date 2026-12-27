import type {
  CustomFieldDefinition,
  FolderListItem,
  LetterListItem,
  ListSystemField,
  MoneyValue,
  RegistryRow,
  TaskListItem,
} from '@nodus/contracts';
import {
  ancestorKindIdOfKey,
  customFieldIdOfKey,
  DEFAULT_COMPANY_TIMEZONE,
  isoValueToCompanyDay,
} from '@nodus/contracts';

import { useAuthStore } from '../../auth-store.js';
import type { ListFieldDefLookup, ListRowValueExtractor } from './list-ext-query.js';

/**
 * Сырые значения полей строк (#435) — клиентское зеркало серверных выражений
 * группировки: ключ группы должен совпасть с серверным (uuid ссылки, день
 * компании для «моментных» полей #1337, число — числом, пусто — null), иначе
 * строка не попадёт в свою группу. Атрибуты — «как хранится»: числа/деньги —
 * числом (float8 ключ сервера), остальное — текстом (ISO-даты упорядочены,
 * uuid — как есть).
 */

/** Регулярка ISO-момента с датой, временем и смещением (зеркало серверного гарда). */
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:?\d{2})$/;

/** День компании для момента — клиентское зеркало `to_char(AT TIME ZONE …)` из
 *  `groupKeySql` (#1337): пояс берётся из auth-стора (устойчиво к мокам без `getState`),
 *  фолбэк — пояс компании; пустые и невалидные строки возвращают `null`. */
const companyDayOf = (iso: string | null | undefined): string | null => {
  if (!iso) return null;
  const tz = useAuthStore.getState?.()?.user?.companyTimezone?.trim() || DEFAULT_COMPANY_TIMEZONE;
  return isoValueToCompanyDay(iso, tz);
};

/** Ищет определение атрибута по id в массиве или Map. */
function findCustomFieldDef(
  definitions: ListFieldDefLookup | undefined,
  id: string,
): Pick<CustomFieldDefinition, 'id' | 'type'> | undefined {
  if (!definitions) return undefined;
  if ('get' in definitions && typeof definitions.get === 'function') {
    return definitions.get(id);
  }
  return (definitions as readonly Pick<CustomFieldDefinition, 'id' | 'type'>[]).find(
    (d) => d.id === id,
  );
}

/** Сырое значение атрибута `cf.<uuid>`: для `datetime` возвращает день компании (#1337). */
function attributeRaw(
  customFields: Record<string, unknown> | undefined,
  field: string,
  definitions?: ListFieldDefLookup,
): string | number | null {
  const id = customFieldIdOfKey(field);
  if (id === null) return null;
  const value = customFields?.[id];
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (Array.isArray(value)) return JSON.stringify(value);
  if (typeof value === 'object') {
    const money = value as MoneyValue;
    return typeof money.amount === 'number' ? money.amount : JSON.stringify(value);
  }
  const str = String(value);
  const def = findCustomFieldDef(definitions, id);
  if (def?.type === 'datetime') {
    return ISO_DATETIME_RE.test(str) ? companyDayOf(str) : null;
  }
  return str;
}

/** Задачи: системные поля — из DTO (createdAt в DTO нет — не группируется). */
export const taskRowValue: ListRowValueExtractor<TaskListItem> = (
  task,
  field: string,
  definitions,
) => {
  switch (field) {
    case 'number':
      return task.number;
    case 'title':
      return task.title;
    case 'stage':
      return task.stage.id;
    case 'deadline':
      return companyDayOf(task.deadline);
    case 'assignee':
      return task.assignee?.id ?? null;
    case 'creator':
      return task.creator.id;
    case 'type':
      return task.type.id;
    case 'project':
      return task.project?.id ?? null;
    case 'folder':
      return task.nodeId;
    case 'decidedBy':
      return task.decidedBy?.id ?? null;
    case 'decidedAt':
      return companyDayOf(task.decidedAt ?? null);
    default:
      return attributeRaw(task.customFields, field, definitions);
  }
};

/** Письма: соответствие всех 19 системных колонок контракта полям DTO писем (#435, #465). */
export const letterRowValue: ListRowValueExtractor<LetterListItem> = (
  letter,
  field: string,
  definitions,
) => {
  switch (field) {
    case 'regNumber':
      return letter.regNumber;
    case 'regDate':
      return letter.regDate;
    case 'correspondent':
      return letter.counterparty?.id ?? null;
    case 'subject':
      return letter.subject;
    case 'sentAt':
      return companyDayOf(letter.sentAt) ?? letter.theirDate ?? null;
    case 'deadline':
      return letter.responseDeadline;
    case 'assignee':
      return letter.addressee?.id ?? null;
    case 'executor':
      return letter.executor?.id ?? null;
    case 'resolver':
      return letter.resolver?.id ?? null;
    case 'author':
      return letter.author?.id ?? null;
    case 'signedBy':
      return letter.signedBy?.id ?? null;
    case 'receiptMethod':
      return letter.receiptMethod?.id ?? null;
    case 'sendMethod':
      return letter.sendMethod?.id ?? null;
    case 'assignmentsCount':
      return letter.assignmentsTotal ?? null;
    case 'spentMinutes':
      return letter.spentMinutes ?? null;
    case 'type':
      return letter.typeId;
    case 'project':
      return letter.project?.id ?? null;
    case 'stage':
      return letter.stage.id;
    default:
      return attributeRaw(letter.customFields, field, definitions);
  }
};

/** Папки проекта (FolderListItem), включая показатели `ind.<uuid>`. */
export function folderRowValue(
  folder: FolderListItem,
  field: string,
  definitions?: ListFieldDefLookup,
  indicatorDefs?: ReadonlyMap<string, { valueKind: string }>,
): string | number | null {
  switch (field) {
    case 'name':
      return folder.name;
    case 'kind':
      return folder.kindId;
    case 'createdAt':
      return companyDayOf(folder.createdAt);
    default: {
      const ancKindId = ancestorKindIdOfKey(field);
      if (ancKindId !== null) return folder.ancestors?.[ancKindId]?.id ?? null;
      if (field.startsWith('ind.')) {
        const indId = field.slice(4);
        const v = folder.indicatorValues?.[indId]?.v;
        if (v === null || v === undefined) return null;
        if (typeof v === 'number') return v;
        if (typeof v === 'string') {
          const indDef = indicatorDefs?.get(indId);
          if (indDef) {
            return indDef.valueKind === 'datetime'
              ? ISO_DATETIME_RE.test(v)
                ? companyDayOf(v)
                : null
              : v;
          }
          return ISO_DATETIME_RE.test(v) ? companyDayOf(v) : v;
        }
        if (typeof v === 'boolean') return v ? 'true' : 'false';
        if (
          typeof v === 'object' &&
          'amount' in v &&
          typeof (v as MoneyValue).amount === 'number'
        ) {
          return (v as MoneyValue).amount;
        }
        return null;
      }
      return attributeRaw(folder.customFields, field, definitions);
    }
  }
}

/** Строки реестра (RegistryRow, #636). */
export const registryRowValue: ListRowValueExtractor<RegistryRow> = (
  row,
  field: string,
  definitions,
) => {
  switch (field) {
    case 'createdAt':
      return companyDayOf(row.createdAt);
    case 'author':
      return row.createdBy.id;
    case 'project':
      return row.projectId;
    case 'folder':
      return row.nodeId;
    case 'task':
      return row.taskId;
    default:
      return attributeRaw(row.customFields, field, definitions);
  }
};

/** Определение атрибута по ключу поля (cf.<uuid>). */
export function definitionOfField(
  definitions: readonly CustomFieldDefinition[],
  field: string,
): CustomFieldDefinition | undefined {
  const id = customFieldIdOfKey(field);
  return id === null ? undefined : definitions.find((d) => d.id === id);
}

export type { ListSystemField };
