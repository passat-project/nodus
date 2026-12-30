import type {
  CustomFieldValues,
  FormulaAggregateFrom,
  FormulaHostKind,
  RecordUserRole,
} from '@nodus/contracts';
import type {
  FormulaDependency,
  FormulaRecord,
  FormulaResolver,
  FormulaSingleSource,
  FormulaValue,
} from '@nodus/formula-engine';

import type { EmployeeFormulaRecord } from '../../directory/ports/employee-formula-values.port.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import type { FormulaRecordData, RecordReadOptions } from '../ports/record-values.port.js';
import type { FormulaRegistrySnapshot } from './formula-meta.service.js';

/** Формирует стабильный ключ кэша записи `FormulaContextCache.records`. */
export function formulaRecordCacheKey(
  kind: FormulaHostKind,
  id: string,
  actor: ProjectActor | undefined,
  asHost: boolean,
  refHost?: RecordReadOptions['refHost'],
): string {
  const refKey = refHost ? `${refHost.kind}:${refHost.id}` : '-';
  return `${kind}:${id}:${actor?.id ?? '-'}:${asHost ? 'h' : 's'}:${refKey}`;
}

/** Что из окружения нужно формуле (по зависимостям AST). */
export interface NeededSources {
  project: boolean;
  parent: boolean;
  folders: boolean;
  nodeTasks: boolean;
  subtasks: boolean;
  relations: boolean;
  company: boolean;
  refs: boolean;
  /** Нужен профиль текущего пользователя (`current_user`, #1808). */
  currentUser: boolean;
  /** Нужны профили сотрудников ролей записи (`record_user`, #1808). */
  recordUserRoles: Set<RecordUserRole>;
  /** Нужен снимок производственного календаря компании (`ВЫХОДНОЙ(...)`, #2061). */
  workCalendar: boolean;
}

export { resolveRefSource } from './formula-ref.js';

export function neededSources(deps: readonly FormulaDependency[]): NeededSources {
  const needed: NeededSources = {
    project: false,
    parent: false,
    folders: false,
    nodeTasks: false,
    subtasks: false,
    relations: false,
    company: false,
    refs: false,
    currentUser: false,
    recordUserRoles: new Set(),
    workCalendar: false,
  };
  for (const dep of deps) {
    switch (dep.kind) {
      case 'project':
        needed.project = true;
        break;
      case 'parent':
        needed.parent = true;
        break;
      case 'folder':
        needed.folders = true;
        break;
      case 'node_tasks':
        needed.nodeTasks = true;
        break;
      case 'related':
        if (dep.selector === 'subtasks') needed.subtasks = true;
        else if (dep.selector === 'relations') needed.relations = true;
        else needed.nodeTasks = true;
        break;
      case 'company':
        needed.company = true;
        break;
      case 'ref':
        needed.refs = true;
        break;
      case 'current_user':
        needed.currentUser = true;
        break;
      case 'record_user':
        if (dep.userRole) needed.recordUserRoles.add(dep.userRole);
        break;
      case 'work_calendar':
        needed.workCalendar = true;
        break;
      case 'system':
        // Системное поле может стоять на любом источнике (родитель, папка,
        // проект, ссылка): грузим все — дешевле, чем неверный null.
        needed.parent = true;
        needed.project = true;
        needed.folders = true;
        needed.refs = true;
        break;
      default:
        break;
    }
  }
  return needed;
}

/** Глобальные переменные компании (Р7): значения всех isCompany-атрибутов. */
export function companyRecord(snapshot: FormulaRegistrySnapshot): {
  values: CustomFieldValues;
  system: Record<string, FormulaValue | undefined>;
} {
  const values: CustomFieldValues = {};
  for (const row of snapshot.byId.values()) {
    if (!row.isCompany || row.companyValue === null || row.companyValue === undefined) continue;
    values[row.id] = row.companyValue.value as CustomFieldValues[string];
  }
  return { values, system: {} };
}

/**
 * Проверяет, относится ли переполнение лимита выборки (`selection_limit`) именно
 * к данному слоту формулы (BIZ-12): одно переполнение ВПР или подзадач не должно
 * ронять остальные независимые формульные колонки той же карточки.
 */
export function isSlotOverflowed(
  deps: readonly FormulaDependency[],
  overflowedSources: ReadonlySet<string>,
): boolean {
  if (overflowedSources.size === 0) return false;
  for (const dep of deps) {
    if (dep.kind === 'node_tasks' || (dep.kind === 'related' && dep.selector === 'node_tasks')) {
      if (overflowedSources.has('node_tasks')) return true;
    } else if (dep.kind === 'related' && dep.selector === 'subtasks') {
      if (overflowedSources.has('subtasks')) return true;
    } else if (
      dep.kind === 'related' &&
      dep.selector === 'relations' &&
      dep.relation &&
      dep.direction
    ) {
      if (overflowedSources.has(`relations:${dep.relation}:${dep.direction}`)) return true;
    } else if (dep.kind === 'registry_lookup' && dep.registryId) {
      const scope = dep.registryScope ?? 'all';
      if (overflowedSources.has(`registry_lookup:${dep.registryId}:${scope}`)) return true;
    }
  }
  return false;
}

/**
 * Собирает `FormulaResolver` поверх предзагруженных источников хоста (#632).
 * Вынесено из `formula-context.service.ts` по правилу I5 (≤ 300 строк).
 */
export function createFormulaResolver(params: {
  hostRecord: FormulaRecord;
  visibleParent: () => FormulaRecordData | null;
  nearestFolder: (kindId: string) => FormulaRecordData | null;
  chainOf: (kindId: string) => FormulaRecordData[];
  project: FormulaRecordData | null;
  company: FormulaRecord;
  refCache: ReadonlyMap<number, FormulaRecordData | null>;
  refEmployeeCache?: ReadonlyMap<number, EmployeeFormulaRecord | null>;
  currentUser?: EmployeeFormulaRecord | null;
  recordUsers?: ReadonlyMap<RecordUserRole, EmployeeFormulaRecord | null>;
  related: ReadonlyMap<string, FormulaRecordData[]>;
  registryLookupCache: ReadonlyMap<string, FormulaRecordData[]>;
  toRecord: (data: FormulaRecordData | null) => FormulaRecord | null;
  toEmployeeRecord?: (data: EmployeeFormulaRecord | null) => FormulaRecord | null;
  isDayOff?: (isoDate: string) => boolean;
}): FormulaResolver {
  const { toRecord, toEmployeeRecord } = params;
  const mapList = (rows: readonly FormulaRecordData[]): FormulaRecord[] =>
    rows.map((row) => toRecord(row)).filter((r): r is FormulaRecord => r !== null);
  return {
    single: (source: FormulaSingleSource) => {
      switch (source.kind) {
        case 'self':
          return params.hostRecord;
        case 'parent_task':
          return toRecord(params.visibleParent());
        case 'folder_nearest':
          return toRecord(params.nearestFolder(source.kindId));
        case 'project':
          return toRecord(params.project);
        case 'company':
          return params.company;
        case 'current_user':
          return toEmployeeRecord ? toEmployeeRecord(params.currentUser ?? null) : null;
        case 'record_user':
          return toEmployeeRecord
            ? toEmployeeRecord(params.recordUsers?.get(source.role) ?? null)
            : null;
        case 'ref_field':
          if (params.refEmployeeCache?.has(source.field)) {
            return toEmployeeRecord
              ? toEmployeeRecord(params.refEmployeeCache.get(source.field) ?? null)
              : null;
          }
          return toRecord(params.refCache.get(source.field) ?? null);
        default:
          return null;
      }
    },
    select: (from: FormulaAggregateFrom) => {
      if (from.kind === 'folder_chain') return mapList(params.chainOf(from.kindId));
      const { selector } = from;
      const key =
        selector.kind === 'subtasks'
          ? 'subtasks'
          : selector.kind === 'node_tasks'
            ? 'node_tasks'
            : `relations:${selector.relation}:${selector.direction}`;
      return mapList(params.related.get(key) ?? []);
    },
    selectRegistry: (registryId: string, scope) =>
      mapList(params.registryLookupCache.get(`${registryId}:${scope}`) ?? []),
    ...(params.isDayOff ? { isDayOff: params.isDayOff } : {}),
  };
}

/**
 * Фильтрует родительскую задачу по правилам Р7 (в) и SEC-08:
 * родитель виден только в том же проекте, не конфиденциальный, а в фоновом
 * пересчёте без актора — также не ограниченного типа.
 */
export function filterVisibleParent(
  parent: FormulaRecordData | null,
  host: FormulaRecordData,
  hasActor: boolean,
): FormulaRecordData | null {
  if (
    !parent ||
    parent.confidential ||
    (!hasActor && parent.restricted) ||
    host.projectId === null
  ) {
    return null;
  }
  if ((parent.projectId ?? null) !== host.projectId) return null;
  return parent;
}

/**
 * Собирает все записи контекста формулы в единый список для батч-загрузки
 * элементов справочников (`loadItems`).
 */
export function collectContextRecords(params: {
  host: FormulaRecordData;
  project: FormulaRecordData | null;
  parent: FormulaRecordData | null;
  nodes: ReadonlyMap<string, FormulaRecordData>;
  related: ReadonlyMap<string, FormulaRecordData[]>;
  registryLookupCache: ReadonlyMap<string, FormulaRecordData[]>;
  refCache: ReadonlyMap<number, FormulaRecordData | null>;
  company: Pick<FormulaRecordData, 'values'>;
  employees?: Iterable<EmployeeFormulaRecord | null>;
}): Pick<FormulaRecordData, 'values'>[] {
  const records: Pick<FormulaRecordData, 'values'>[] = [
    params.host,
    ...(params.project ? [params.project] : []),
    ...(params.parent ? [params.parent] : []),
  ];
  records.push(...params.nodes.values());
  for (const rows of params.related.values()) records.push(...rows);
  for (const rows of params.registryLookupCache.values()) records.push(...rows);
  for (const target of params.refCache.values()) {
    if (target) records.push(target);
  }
  if (params.employees) {
    for (const emp of params.employees) {
      if (emp) records.push(emp);
    }
  }
  records.push(params.company);
  return records;
}
