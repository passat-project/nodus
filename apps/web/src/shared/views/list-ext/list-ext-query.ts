import type {
  ConditionPredicate,
  CustomFieldDefinition,
  FilterGroup,
  ListEntity,
  ListGroup,
  ListSort,
  ListSystemField,
  ListTotal,
} from '@nodus/contracts';
import { LIST_SYSTEM_FIELDS_BY_ENTITY } from '@nodus/contracts';

/**
 * Транспорт расширения списка (#435): ext-параметры в query (честный JSON,
 * как у сервера — `?filter=%5B…%5D&sort=…`), карта «колонка реестра → поле
 * списка» и сырые значения полей строк для группировки (ключ группы — то же
 * выражение, что на сервере: uuid-ссылки, ISO-даты, числа).
 */

/** Запрос с расширением: любое из полей заполнено — список идёт ext-конвейером
 *  (сервер: hasListExt). Пустые массивы тоже значимы (прошли сброс). */
export interface ListExtParams {
  filter: ConditionPredicate[];
  sort: ListSort[];
  group?: ListGroup;
  totals: ListTotal[];
  /** Универсальное серверное дерево условий (#1319). */
  filterTree?: FilterGroup | null;
  /** Идентификатор сохранённого серверного фильтра (`viewId`, #1319). */
  viewId?: string;
  /** Срез завершённых задач за последние N дней (#1319). */
  recentClosedDays?: number;
}

export function hasListExtParams(ext: ListExtParams): boolean {
  return (
    ext.filter.length > 0 ||
    ext.sort.length > 0 ||
    ext.group !== undefined ||
    ext.totals.length > 0 ||
    Boolean(ext.filterTree) ||
    Boolean(ext.viewId) ||
    Boolean(ext.recentClosedDays)
  );
}

/** Добавить ext-параметры в URLSearchParams (никогда не пустые значения —
 *  присутствие параметра переключает конвейер сервера). */
export function applyExtParams(params: URLSearchParams, ext: ListExtParams): URLSearchParams {
  if (ext.filter.length > 0) params.set('filter', JSON.stringify(ext.filter));
  if (ext.sort.length > 0) params.set('sort', JSON.stringify(ext.sort));
  if (ext.group) params.set('group', JSON.stringify(ext.group));
  if (ext.totals.length > 0) params.set('totals', JSON.stringify(ext.totals));
  if (ext.filterTree) params.set('filterTree', JSON.stringify(ext.filterTree));
  if (ext.viewId) params.set('viewId', ext.viewId);
  if (ext.recentClosedDays) params.set('recentClosedDays', String(ext.recentClosedDays));
  return params;
}

/** Серверное поле списка из id колонки реестра: системные поля журнала
 *  называются как в контракте (совпадение id — прямое), атрибуты cf.<uuid>
 *  проходят насквозь; используется для сохранения колонок вида (`SavedView`) и CSV-экспорта. */
export function listFieldOfColumn(entityId: string, entity: ListEntity): string | null {
  if (entityId.startsWith('cf.')) return entityId;
  if (entity === 'folder' && (entityId.startsWith('ind.') || entityId.startsWith('ancestor.'))) {
    return entityId;
  }
  const allowed = LIST_SYSTEM_FIELDS_BY_ENTITY[entity] as readonly string[];
  return allowed.includes(entityId) ? entityId : null;
}

/**
 * Серверное поле, поддерживающее сортировку/группировку из id колонки (#2018):
 * вычисляемое поле `awaiting` задач сохраняется в `SavedView` и выгружается в CSV,
 * но не поддерживает серверную сортировку (API отвечает `422 LIST_FIELD_INVALID`).
 */
export function sortableListFieldOfColumn(entityId: string, entity: ListEntity): string | null {
  if (entity === 'task' && entityId === 'awaiting') return null;
  return listFieldOfColumn(entityId, entity);
}

/** Источник определений атрибутов (массив или Map) для распознавания моментных полей. */
export type ListFieldDefLookup =
  | readonly Pick<CustomFieldDefinition, 'id' | 'type'>[]
  | ReadonlyMap<string, Pick<CustomFieldDefinition, 'id' | 'type'>>;

/** Сырое значение поля строки — то же выражение, по которому сервер считает
 *  ключ группы: uuid ссылок, день компании (`YYYY-MM-DD`) для моментных полей
 *  (#1337), число — числом, пусто — null. Задачи и письма несут всюду ref'ы в
 *  DTO; createdAt задач/писем в DTO нет — поле не группируется (см. groupableFields). */
export type ListRowValueExtractor<T> = (
  row: T,
  field: string,
  definitions?: ListFieldDefLookup,
) => string | number | null;

/** Системные поля сущности, доступные И клиенту (значение есть в DTO) — для
 *  выбора поля группировки; сортировка доступна всем полям сущности. */
export const GROUPABLE_SYSTEM_FIELDS: Record<ListEntity, readonly ListSystemField[]> = {
  task: [
    'number',
    'title',
    'stage',
    'deadline',
    'assignee',
    'creator',
    'type',
    'project',
    'folder',
    'decidedBy',
    'decidedAt',
  ],
  letter: [
    'deadline',
    'regDate',
    'sentAt',
    'correspondent',
    'project',
    'stage',
    'assignee',
    'executor',
    'resolver',
    'author',
    'signedBy',
    'receiptMethod',
    'sendMethod',
    'type',
  ],
  folder: ['name', 'kind', 'createdAt'],
  registry_row: ['createdAt', 'author', 'project', 'folder', 'task'],
  project: [],
  employee: [],
  absence: [],
  counterparty: [],
  meeting: [],
  resource_booking: [],
  resource_type: [],
  storage: [],
};

/** Сопоставление сущности списка модулю кастомных атрибутов (`undefined` — атрибутов нет). */
export function listEntityToCustomFieldModule(
  entity: ListEntity,
): 'task' | 'letter' | 'project' | 'node' | 'registry' | 'resource' | 'employee' | undefined {
  switch (entity) {
    case 'task':
      return 'task';
    case 'letter':
      return 'letter';
    case 'project':
      return 'project';
    case 'folder':
      return 'node';
    case 'registry_row':
      return 'registry';
    case 'employee':
      return 'employee';
    case 'resource_booking':
      return 'resource';
    default:
      return undefined;
  }
}
