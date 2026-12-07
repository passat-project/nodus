import type { InjectionToken } from '@nestjs/common';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Read-порт задач для ссылок-значений атрибутов (Р5 #631): валидатор
 * значений и гидратор ссылок модуля custom-fields проверяют цель-задачу и
 * читают её название через этот порт, не трогая таблицы задач (I3).
 * Критерии — план #631 §6: существует и не удалена; конфиденциальная —
 * только участникам (иначе цель «не существует», без оракула секретности).
 */
export const TASK_REF_READER: InjectionToken = 'TASK_REF_READER';

/** Актёр запроса: id + права из токена (для view-надзора). */
export interface TaskRefViewer {
  id: string;
  permissions: readonly string[];
}

/** Ссылка на задачу для значений атрибутов: имя показывается только при
 *  доступе; `deleted` — мягко удалённая цель («запись удалена»). */
export interface TaskRefInfo {
  id: string;
  number?: number;
  name: string;
  deleted: boolean;
  /** Проект и папка задачи (для проверки согласованности контекста реестров #636). */
  projectId?: string | null;
  nodeId?: string | null;
}

export interface TaskRefReader {
  /** Задачи по id (включая мягко удалённые — различие «нет доступа» и
   *  «запись удалена»); пустой список — быстрый выход. При передаче `tx`
   *  читает в рамках текущей транзакции (видно задачи, созданные шагом). */
  refs(taskIds: readonly string[], tx?: TransactionClient): Promise<TaskRefInfo[]>;

  /** Видима ли задача актёру (существует, не удалена; конфиденциальная —
   *  участник или надзор). */
  visibleFor(taskId: string, viewer: TaskRefViewer): Promise<boolean>;

  /** Батч видимости (#641): один SQL на пачку вместо запроса на ссылку.
   *  `includeDeleted` — «была видима до удаления»: только для плашки
   *  «запись удалена» (оракул не раскрывается — невидимая цель не входит). */
  visibleForMany(
    taskIds: readonly string[],
    viewer: TaskRefViewer,
    opts?: { includeDeleted?: boolean },
  ): Promise<ReadonlySet<string>>;

  /** Список id конфиденциальных и скрытых по типу задач, НЕ видимых актору (#636):
   *  используется для invoker-rights SQL-фильтрации строк реестров без доступа к таблице tasks. */
  hiddenTaskIdsFor?(viewer: TaskRefViewer): Promise<string[]>;
}
