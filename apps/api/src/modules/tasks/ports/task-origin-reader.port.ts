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

/** Запись-источник созданной задачи (вид — как `RecordOrigin.sourceKind`). */
export interface TaskOriginSource {
  kind: 'task' | 'letter' | 'project' | 'node';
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
}
