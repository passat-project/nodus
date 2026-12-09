import type {
  CustomFieldDefinition,
  FolderListItem,
  LetterListItem,
  ListSystemField,
  MoneyValue,
  RegistryRow,
  TaskListItem,
} from '@nodus/contracts';
import { companyDate, customFieldIdOfKey, DEFAULT_COMPANY_TIMEZONE } from '@nodus/contracts';

import { useAuthStore } from '../../auth-store.js';
import type { ListRowValueExtractor } from './list-ext-query.js';

/**
 * Сырые значения полей строк (#435) — клиентское зеркало серверных выражений
 * группировки: ключ группы должен совпасть с серверным (uuid ссылки, день
 * компании для «моментных» полей #1337, число — числом, пусто — null), иначе
 * строка не попадёт в свою группу. Атрибуты — «как хранится»: числа/деньги —
 * числом (float8 ключ сервера), остальное — текстом (ISO-даты упорядочены,
 * uuid — как есть).
 */

/** День компании для момента — тот же `to_char(AT TIME ZONE …)`, что в
 *  `groupKeySql` на сервере (#1337): пояс — из карточки пользователя,
 *  по умолчанию пояс компании. */
const companyDayOf = (iso: string | null | undefined): string | null => {
  if (!iso) return null;
  const tz = useAuthStore.getState().user?.companyTimezone ?? DEFAULT_COMPANY_TIMEZONE;
  return companyDate(new Date(iso), tz);
};

function attributeRaw(
  customFields: Record<string, unknown> | undefined,
  field: string,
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
  return String(value);
}

/** Задачи: системные поля — из DTO (createdAt в DTO нет — не группируется). */
export const taskRowValue: ListRowValueExtractor<TaskListItem> = (task, field: string) => {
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
      return attributeRaw(task.customFields, field);
  }
};

/** Письма: соответствие всех 19 системных колонок контракта полям DTO писем (#435, #465). */
export const letterRowValue: ListRowValueExtractor<LetterListItem> = (letter, field: string) => {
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
      return companyDayOf(letter.sentAt) ?? letter.theirDate;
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
      return attributeRaw(letter.customFields, field);
  }
};

/** Папки проекта (FolderListItem). */
export const folderRowValue: ListRowValueExtractor<FolderListItem> = (folder, field: string) => {
  switch (field) {
    case 'name':
      return folder.name;
    case 'kind':
      return folder.kindId;
    case 'createdAt':
      return companyDayOf(folder.createdAt);
    default: {
      if (field.startsWith('ind.')) {
        const indId = field.slice(4);
        const v = folder.indicatorValues?.[indId]?.v;
        if (v === null || v === undefined) return null;
        if (typeof v === 'number' || typeof v === 'string') return v;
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
      return attributeRaw(folder.customFields, field);
    }
  }
};

/** Строки реестра (RegistryRow, #636). */
export const registryRowValue: ListRowValueExtractor<RegistryRow> = (row, field: string) => {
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
      return attributeRaw(row.customFields, field);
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
