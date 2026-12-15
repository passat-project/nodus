import { z } from 'zod';

/**
 * Справочник сущностей и системных полей списков (#435, #1319):
 * допустимые сущности, поддержка CSV-выгрузки и карта системных полей.
 */

/** Строки списков, журналов и календаря портала (#435, #636, #1319). */
export const listEntitySchema = z.enum([
  'task',
  'letter',
  'folder',
  'registry_row',
  'project',
  'employee',
  'absence',
  'counterparty',
  'meeting',
  'resource_booking',
  'resource_type',
  'storage',
]);
export type ListEntity = z.infer<typeof listEntitySchema>;

/** Сущности, поддерживающие потоковую выгрузку CSV через `POST /views/export`. */
export const EXPORTABLE_LIST_ENTITIES = ['task', 'letter', 'folder', 'registry_row'] as const;
export type ExportableListEntity = (typeof EXPORTABLE_LIST_ENTITIES)[number];

/** Проверяет, поддерживает ли сущность CSV-выгрузку через `POST /views/export`. */
export function isExportableListEntity(entity: ListEntity): entity is ExportableListEntity {
  return (EXPORTABLE_LIST_ENTITIES as readonly string[]).includes(entity);
}

/** Системные поля списков (сводный словарь по 12 сущностям; применимость по сущности —
 *  картой ниже). `decidedBy`/`decidedAt` — «кто решил / когда» из журнала переходов (#435). */
export const listSystemFieldSchema = z.enum([
  'number',
  'title',
  'stage',
  'deadline',
  'createdAt',
  'assignee',
  'type',
  'project',
  'folder',
  'decidedBy',
  'decidedAt',
  'systemState',
  'completedAt',
  'creator',
  'outcome',
  'resultIssued',
  'regNumber',
  'regDate',
  'correspondent',
  'sentAt',
  'subject',
  'executor',
  'resolver',
  'author',
  'signedBy',
  'receiptMethod',
  'sendMethod',
  'assignmentsCount',
  'spentMinutes',
  'name',
  'kind',
  'task',
  'code',
  'portfolio',
  'archived',
  'manager',
  'participant',
  'fullName',
  'email',
  'department',
  'position',
  'status',
  'user',
  'hasAbsence',
  'dateFrom',
  'dateTo',
  'shortName',
  'unp',
  'address',
  'rsvpStatus',
  'organizer',
  'attendee',
  'resource',
  'visibility',
  'repeating',
  'typeId',
  'resourceId',
  'holderUserId',
  'ownerUserId',
  'resourceStatus',
  'openEnded',
  'linkedToMeeting',
  'module',
  'owner',
  'mimeGroup',
  'sizeBytes',
]);
export type ListSystemField = z.infer<typeof listSystemFieldSchema>;

/** Системные поля, имеющие смысл у сущности списка: чего нет — панель не
 *  предлагает, серверное указание чужого — 422. */
export const LIST_SYSTEM_FIELDS_BY_ENTITY = {
  task: [
    'number',
    'title',
    'stage',
    'deadline',
    'createdAt',
    'assignee',
    'type',
    'project',
    'folder',
    'decidedBy',
    'decidedAt',
    'systemState',
    'completedAt',
    'creator',
    'outcome',
    'resultIssued',
  ],
  letter: [
    'regNumber',
    'regDate',
    'correspondent',
    'subject',
    'sentAt',
    'createdAt',
    'deadline',
    'assignee',
    'executor',
    'resolver',
    'author',
    'signedBy',
    'receiptMethod',
    'sendMethod',
    'assignmentsCount',
    'spentMinutes',
    'type',
    'project',
    'stage',
  ],
  folder: ['name', 'kind', 'createdAt'],
  registry_row: ['createdAt', 'author', 'project', 'folder', 'task'],
  project: [
    'code',
    'name',
    'type',
    'stage',
    'portfolio',
    'archived',
    'manager',
    'participant',
    'createdAt',
  ],
  employee: ['fullName', 'email', 'department', 'position', 'manager', 'status', 'createdAt'],
  absence: ['user', 'department', 'type', 'status', 'hasAbsence', 'dateFrom', 'dateTo'],
  counterparty: ['shortName', 'fullName', 'unp', 'address', 'archived', 'createdAt'],
  meeting: ['title', 'rsvpStatus', 'organizer', 'attendee', 'resource', 'visibility', 'repeating'],
  resource_booking: [
    'title',
    'typeId',
    'resourceId',
    'status',
    'holderUserId',
    'ownerUserId',
    'resourceStatus',
    'openEnded',
    'linkedToMeeting',
  ],
  resource_type: ['name', 'archived'],
  storage: ['module', 'owner', 'mimeGroup', 'sizeBytes', 'createdAt'],
} as const satisfies Record<ListEntity, readonly ListSystemField[]>;
