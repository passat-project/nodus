import type { InjectionToken } from '@nestjs/common';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type {
  ConditionRecordData,
  ConditionSelection,
} from '../../custom-fields/ports/condition-records.port.js';
import type { FormulaRecordData } from '../../custom-fields/ports/record-values.port.js';

/**
 * Read-порт проектов и папок как источников формул (#632, Р6/Р11).
 * Реализация живёт в projects (владелец таблиц, I3); custom-fields собирает
 * резолвер движка. Секретные проекты недоступны через формулы по
 * построению: источники не выходят за проект хоста (Р7).
 */
export const PROJECT_FORMULA_VALUES: InjectionToken = 'PROJECT_FORMULA_VALUES';

export interface ProjectFormulaValues {
  /** Карточка проекта-источника. */
  project(projectId: string, tx?: TransactionClient): Promise<FormulaRecordData | null>;

  /** Папка-источник (включая вид папки в placeId). */
  node(nodeId: string, tx?: TransactionClient): Promise<FormulaRecordData | null>;

  /** Срез папок проекта: цепочки предков и агрегаты по цепочке (Р6). */
  projectNodes(projectId: string, tx?: TransactionClient): Promise<FormulaRecordData[]>;

  /** Проект полной выборки условий (#635): без фильтра видимости — квантор
   *  честный; видимость фильтрует причина (рефс-ридер проектов). Единичная
   *  запись — потолка не превышает. */
  conditionProject(projectId: string, tx?: TransactionClient): Promise<ConditionRecordData | null>;

  /** Папка-хост полной выборки условий (#856): читает саму папку без
   *  межпроектной фильтрации видимости (доступ к хосту проверяет вызывающий). */
  conditionNode(nodeId: string, tx?: TransactionClient): Promise<ConditionRecordData | null>;

  /** Все папки проекта полной выборки условий (#635, субъект project_folders):
   *  фильтр по типу папки делает вызывающий (typeId записи = вид папки).
   *  Сверх потолка CONDITION_LIMITS.selection записи не возвращаются
   *  (`overflowed`) — проверка по такой выборке не считается. */
  conditionNodes(projectId: string, tx?: TransactionClient): Promise<ConditionSelection>;

  /** Проекты/папки по перекрёстным ссылкам (#635, субъекты ref_field / created_source):
   *  работает fail-closed по умолчанию — закрытые проекты и их папки исключаются
   *  всегда, кроме прямо разрешённого `opts.excludeSecretExceptProjectId`. */
  conditionRecords(
    kind: 'project' | 'node',
    ids: readonly string[],
    tx?: TransactionClient,
    opts?: { excludeSecretExceptProjectId?: string | null },
  ): Promise<ConditionRecordData[]>;
}
