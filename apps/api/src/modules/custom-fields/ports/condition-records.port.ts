import type { InjectionToken } from '@nestjs/common';
import type { ConditionSubject, CustomFieldValues, FormulaHostKind } from '@nodus/contracts';
import { CONDITION_LIMITS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import type { FormulaRecordData } from './record-values.port.js';

/**
 * Порт чтения множеств общей выборки #635 (unified-model §7 «Одна выборка
 * на всё»). Субъекты условия (подзадачи, связи, задачи папки/проекта, папки
 * проекта, сам проект, записи по ссылке, задачи из происхождения) мапятся на
 * множества записей ЗДЕСЬ, в композиции портов владельцев
 * (tasks/correspondence/projects) — модуль workflows не читает чужие таблицы
 * (I3), а custom-fields не знает семантики условий (он только собирает
 * записи).
 *
 * Три закона выборки (#635):
 * - квантор честный: полная выборка содержит ВСЕ живые записи, включая
 *   конфиденциальные и невидимые актору (иначе «все выполнены» врёт);
 *   мягко удалённые (deletedAt) исключаются всегда;
 * - видимость одна: в причину попадают только записи, видимые нажавшему
 *   (записи — той же функцией видимости, что у списков/карточек);
 * - потолок выборки: записей больше CONDITION_LIMITS.selection — выборка
 *   НЕ считается (fail-closed: условие ложно, проверка держит кнопку с
 *   причиной-переполнением); список множеств читается одним запросом с
 *   общим потолком, единичные записи потолком не ограничены.
 */
export const CONDITION_RECORDS_READER: InjectionToken = 'CONDITION_RECORDS_READER';

/** Результат чтения множества: записи + признак переполнения потолка. */
export interface ConditionSelection {
  records: ConditionRecordData[];
  /** Множество больше CONDITION_LIMITS.selection — квантор не считается. */
  overflowed: boolean;
}

/** Обрезка выборки по потолку (#635): take LIMIT+1 → records ≤ LIMIT. */
export function capSelection(rows: readonly ConditionRecordData[]): ConditionSelection {
  const overflowed = rows.length > CONDITION_LIMITS.selection;
  return {
    records: overflowed ? rows.slice(0, CONDITION_LIMITS.selection) : [...rows],
    overflowed,
  };
}

/** Единичная выборка (self/project/ref_field): потолка не превышает. */
export function singleSelection(records: ConditionRecordData[]): ConditionSelection {
  return { records, overflowed: false };
}

/** Преобразование `FormulaRecordData` строки реестра в запись общей выборки (#636). */
export function conditionRecordFromFormula(row: {
  kind: FormulaHostKind;
  id: string;
  system: Readonly<Record<string, unknown>>;
  placeId: string | null;
  values: CustomFieldValues;
  projectId: string | null;
  parentId: string | null;
  nodeId: string | null;
  letterId?: string | null;
}): ConditionRecordData {
  return {
    kind: row.kind,
    id: row.id,
    name: typeof row.system.title === 'string' && row.system.title ? row.system.title : row.id,
    typeId: row.placeId,
    stageId: null,
    values: row.values,
    projectId: row.projectId,
    parentId: row.parentId,
    nodeId: row.nodeId,
    taskId: row.parentId,
    letterId: row.letterId ?? null,
  };
}

/** Восстановление записи общей выборки из снимка удалённой строки реестра (#636). */
export function conditionRecordFromSnapshot(
  id: string,
  snapshot: NonNullable<ConditionHost['snapshot']>,
): ConditionRecordData {
  return {
    kind: 'registry_row',
    id,
    name: id,
    typeId: snapshot.typeId,
    stageId: null,
    values: snapshot.values,
    projectId: snapshot.projectId,
    parentId: snapshot.taskId ?? null,
    nodeId: snapshot.nodeId,
    taskId: snapshot.taskId ?? null,
    letterId: snapshot.letterId ?? null,
  };
}

/** Восстановление контекста формулы (`FormulaRecordData`) из снимка удалённой строки реестра (#636). */
export function formulaHostFromSnapshot(host: ConditionHost): FormulaRecordData | undefined {
  if (host.kind !== 'registry_row' || !host.snapshot) return undefined;
  return {
    kind: 'registry_row',
    id: host.id,
    projectId: host.snapshot.projectId,
    nodeId: host.snapshot.nodeId,
    parentId: host.snapshot.taskId ?? null,
    letterId: host.snapshot.letterId ?? null,
    placeId: host.snapshot.typeId,
    confidential: false,
    values: host.snapshot.values,
    system: {},
  };
}

/** Запись общей выборки: что нужно предикатам (тип/поля/стадия) и причинам. */
export interface ConditionRecordData {
  kind: FormulaHostKind;
  id: string;
  /** Имя для причины («Задание → КЖ1.1»): название задачи/письма/проекта/папки. */
  name: string;
  /** Место записи: тип процесса (task/letter), тип проекта, вид папки. */
  typeId: string | null;
  /** Стадия маршрута записи (task/letter); у проекта/папки статусов нет (#856). */
  stageId: string | null;
  /** Значения атрибутов (JSONB как есть). */
  values: CustomFieldValues;
  /** Материализованные показатели папки (`project_nodes.indicator_values`, #865). */
  indicatorValues?: Readonly<Record<string, { v?: unknown } | null>>;
  projectId: string | null;
  parentId: string | null;
  nodeId: string | null;
  /** Задача и письмо контекста (для строки реестра `registry_row`, #636). */
  taskId?: string | null;
  letterId?: string | null;
  /** Запись видна только участникам (#463): поручение из конфиденциального
   *  письма наследует видимость источника. У проекта и папки признака нет. */
  confidential?: boolean;
  /** Задача ограниченного типа (`taskVisibility === 'restricted'`, #856): используется
   *  как defense-in-depth при итерации `for_each` из контекста проекта/папки. */
  restricted?: boolean;
}

/** Запись-хост выборки: категория сущности движка маршрутов (`task | letter | project`),
 *  `node` — папка дерева проекта (`node_created`/`node_field_changed`, #448/#38),
 *  `registry_row` — строка реестра (`registry_row_created/updated/deleted`, #636). */
export interface ConditionHost {
  kind: 'task' | 'letter' | 'project' | 'node' | 'registry_row';
  id: string;
  /** Снимок контекста удалённой строки из payload события `registry.row_deleted` (#636). */
  snapshot?: Pick<
    ConditionRecordData,
    'typeId' | 'projectId' | 'nodeId' | 'taskId' | 'letterId' | 'values'
  >;
}

export interface ConditionRecordsReader {
  /** Полная выборка субъекта у записи-хоста (#635): все живые записи —
   *  включая невидимые актору (квантор честный); мягко удалённые исключены.
   *  Хост отсутствует/удалён — пустая выборка. Сверх потолка
   *  CONDITION_LIMITS.selection записи не возвращаются, `overflowed: true`:
   *  проверка по такой выборке не считается (fail-closed). */
  selection(
    host: ConditionHost,
    subject: ConditionSubject,
    tx?: TransactionClient,
  ): Promise<ConditionSelection>;

  /** Какие из записей видны актору — фильтр причин («видимость одна»):
   *  возвращает подмножество id. */
  visibleOf(
    records: readonly ConditionRecordData[],
    actor: ProjectActor,
    tx?: TransactionClient,
  ): Promise<ReadonlySet<string>>;
}
