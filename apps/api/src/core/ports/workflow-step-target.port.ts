import type { StepPeople, TaskPriority } from '@nodus/contracts';

import type { TransactionClient } from '../database/transaction-runner.js';

/**
 * Цель шагов кнопок и правил (#634, ADR-0037 п.6): что шаг каталога умеет
 * сделать с записью модуля-владельца. Движок шагов («Процессы») не знает
 * таблиц сущностей — модуль-владелец регистрирует реализацию по статическому
 * маркеру `static readonly stepRecordKind` (DiscoveryService, тот же приём,
 * что адаптеры движка `workflowCategory`).
 *
 * Все методы пишут ОТ ИМЕНИ СИСТЕМЫ в транзакции нажатия: права нажавшего на
 * запись не проверяются (шаг выполняет настроенное), но правила данных
 * действуют — формульная ячейка, замок поля, поле не у типа, неактивный
 * сотрудник отвергаются `DomainException` (нажатие откатывается целиком).
 * События и история — забота владельца, как у обычной правки: `EventBus`
 * сам добавляет отметку источника (`AutomationContext`).
 */
export type StepRecordKind = 'task' | 'letter' | 'project' | 'node';

/** Кто нажал (или владелец правила): автор в истории и событиях. */
export interface StepExecutor {
  actorId: string;
}

/** Разрешённое значение поля шага: `deadline` — ISO-момент или null,
 *  `priority` — приоритет задачи, `cf.<uuid>` — значение атрибута (null —
 *  очистить). Формулы движок уже посчитал. */
export type StepFieldValues = Readonly<{
  deadline?: string | null;
  priority?: TaskPriority;
  customFields?: Readonly<Record<string, unknown>>;
}>;

export interface StepParticipantsChange {
  /** Новый ответственный; undefined — не менять. */
  assigneeId?: string;
  /** Добавить соисполнителей/наблюдателей (уже участвующие — без изменений). */
  coexecutorIds: readonly string[];
  observerIds: readonly string[];
}

export interface WorkflowStepTarget {
  readonly recordKind: StepRecordKind;

  /** Записать значения полей записи. */
  writeFields(
    tx: TransactionClient,
    recordId: string,
    values: StepFieldValues,
    by: StepExecutor,
  ): Promise<void>;

  /** Участники записи (задачи). */
  changeParticipants?(
    tx: TransactionClient,
    recordId: string,
    change: StepParticipantsChange,
    by: StepExecutor,
  ): Promise<void>;

  /** Связь задач `fromId → toId` вида `kind` (повтор — без изменений). */
  link?(
    tx: TransactionClient,
    fromId: string,
    toId: string,
    kind: 'relates' | 'blocks' | 'precedes' | 'duplicates',
    by: StepExecutor,
  ): Promise<void>;

  /** Люди источника в контексте записи-хозяина шага (активные сотрудники,
   *  порядок источника, без дублей). */
  resolvePeople?(tx: TransactionClient, recordId: string, source: StepPeople): Promise<string[]>;
}
