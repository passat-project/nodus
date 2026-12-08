import type { InjectionToken } from '@nestjs/common';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { TaskRefViewer } from './task-ref-reader.port.js';

/**
 * Read-порт «задачи, созданные из записи» (#463): связь «поручение ← письмо»
 * хранится в `record_origins` (#436), и карточка письма читает её только
 * через этот порт — таблиц задач и происхождений письма не касается (I3,
 * ADR-0012). Видимость — та же функция, что у списка и карточки задачи
 * (`visibleTasksWhere`): конфиденциальное поручение чужому не возвращается.
 */
export const TASK_ORIGIN_READER: InjectionToken = 'TASK_ORIGIN_READER';

/** Запись-источник созданной задачи (вид — как `RecordOrigin.sourceKind`, DATA-20). */
export interface TaskOriginSource {
  kind: 'task' | 'letter' | 'project' | 'node' | 'registry_row';
  id: string;
}

/** Строка «созданная задача» для блока «Поручения» записи-источника. */
export interface CreatedTaskRow {
  id: string;
  number: number;
  title: string;
  typeId: string;
  stageId: string;
  stageName: string;
  stageColor: string | null;
  /** Фаза задачи (`tasks.system_state`), как в DTO задачи. */
  systemState: string;
  /** Итог целевой стадии; null — не в итоге. */
  outcome: 'success' | 'cancelled' | 'rejected' | null;
  assigneeId: string | null;
  /** ISO 8601 UTC. */
  deadline: string | null;
  /** Своё время задачи. */
  spentMinutes: number;
  /** Своё + всех живых подзадач на любую глубину. */
  spentWithSubtasks: number;
  /** Есть текущий итог (`task_results`). */
  hasResult: boolean;
  /** ISO. */
  createdAt: string;
}

/** Снимок итога задачи для сообщения шага «Написать в чат» (#463): задача,
 *  созданная из записи-источника, получила итог — блок «Задача «…»: итог» в
 *  чате записи. Снимок на момент события: правки итога блок не догоняют. */
export interface TaskResultSnapshot {
  taskId: string;
  number: number;
  title: string;
  /** Название текущей стадии задачи (как в DTO). */
  stageName: string;
  /** Итог целевой стадии; null — не в итоге. */
  outcome: 'success' | 'cancelled' | 'rejected' | null;
  /** Текст последней ревизии итога (`task_results`), обрезан до 5000. */
  text: string;
}

/** Агрегированная статистика поручений записи-источника (#465). */
export interface TaskOriginStats {
  total: number;
  closed: number;
  spentMinutes: number;
}

/** Снимок живой задачи проекта для движка схемы, редактора и вех (#38). */
export interface ProjectSchemeTaskRow {
  id: string;
  number: number;
  title: string;
  typeId: string;
  nodeId: string | null;
  stageId: string;
  stageName: string;
  stageSortOrder: number;
  systemState: string;
  outcome: 'success' | 'cancelled' | 'rejected' | null;
  assigneeId: string | null;
  /** Признак конфиденциальной задачи (исключается из не-схемного фолбэк-сопоставления по `typeId`). */
  confidential?: boolean;
  customFields: Record<string, unknown>;
  /** Идентификатор карточки схемы, если задача создана схемой (`ownerKind = 'scheme'`). */
  originCardId: string | null;
  originStepId: string | null;
  originValueKey: string | null;
  createdAt: Date;
}

export interface TaskOriginReader {
  /** Живые задачи, созданные из записи, ВИДИМЫЕ смотрящему (та же функция
   *  видимости, что карточка/списки задач). Порядок created_at, id; не
   *  больше 200. */
  createdFrom(
    source: TaskOriginSource,
    viewer: TaskRefViewer,
    tx?: TransactionClient,
  ): Promise<CreatedTaskRow[]>;

  /** Сколько живых задач создано из записи — без видимости (серверные
   *  правила, напр. «проект письма только чтение»). */
  countCreatedFrom(source: TaskOriginSource, tx?: TransactionClient): Promise<number>;

  /** Все люди живых созданных задач: постановщик, ответственный,
   *  соисполнители, наблюдатели — без дублей, без видимости (проекция круга
   *  записи-источника). */
  participantsOfCreated(source: TaskOriginSource, tx?: TransactionClient): Promise<string[]>;

  /** Запись-источник задачи (по record_origins) или null. */
  originOf(taskId: string, tx?: TransactionClient): Promise<TaskOriginSource | null>;

  /** Снимок итога задачи для блока сообщения шага (#463): БЕЗ проверки
   *  видимости — видимость блока задаёт чат записи-источника (круг письма
   *  включает участников поручений). Удалённая или несуществующая задача —
   *  null; итога нет — пустой текст. */
  resultSnapshot(taskId: string, tx?: TransactionClient): Promise<TaskResultSnapshot | null>;

  /** Агрегаты всех живых поручений записи (всего, завершено, сумма часов с
   *  подзадачами в минутах) — денормализация колонок журнала писем (#465). */
  statsForSource?(source: TaskOriginSource, tx?: TransactionClient): Promise<TaskOriginStats>;

  /** Ищет id исходного письма по задаче (включая подзадачи поручения до 16
   *  уровней вверх по parentId) для обновления часов письма (#465). */
  rootLetterOriginOf?(taskId: string, tx?: TransactionClient): Promise<string | null>;

  /** Все живые задачи проекта вместе с их происхождением в схеме и метаданными стадии (#38). */
  projectSchemeTasks?(projectId: string, tx?: TransactionClient): Promise<ProjectSchemeTaskRow[]>;
}
