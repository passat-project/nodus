import type {
  ProjectCompositionInput,
  RecordOrigin,
  StepPeople,
  TaskPriority,
  WorkflowStep,
} from '@nodus/contracts';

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
  /** Системные поля письма (#463) и проекта (#856): текст резолюции, люди
   *  письма и крайний срок проекта (`endDate` в формате YYYY-MM-DD; null — очистить). */
  system?: Readonly<
    Partial<Record<'resolution' | 'executor' | 'resolver' | 'addressee' | 'endDate', string | null>>
  >;
  /** Идентификаторы атрибутов, чьи значения-ссылки получены самим шагом (например,
   *  только что созданная строка реестра для `saveToField`): для них проверяется
   *  существование без фильтрации по правам актора, остальные поля проверяются с актором (#636). */
  trustedFieldIds?: readonly string[];
  /** Разрешить запись в `readOnlyFields` текущей стадии (только для шагов собственного маршрута,
   *  пишущих в саму запись-триггер `triggerHost` либо `saveToField` в только что созданную задачу). */
  allowStageReadOnly?: boolean;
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

  /** Создание папок проекта по дереву из элемента формы «Состав проекта» (#468). */
  createFoldersFromTree?(
    tx: TransactionClient,
    projectId: string,
    composition: ProjectCompositionInput,
    actor: { id: string; permissions: readonly string[] },
  ): Promise<string[]>;
}

/** Задача, которую создаёт шаг «Создать задачи по шаблону» (#436): всё уже
 *  посчитано исполнителем шагов (формулы шаблона, место, исполнитель). */
export interface StepTaskCreateInput {
  typeId: string;
  title: string;
  /** Описание задачи (форма создания в окне шага, #463). */
  description?: string;
  projectId: string | null;
  nodeId: string | null;
  parentId: string | null;
  assigneeId: string | null;
  /** Соисполнители и наблюдатели из формы окна (#463): только действующие
   *  сотрудники — как ответственный, иначе 422. */
  coexecutorIds?: string[];
  observerIds?: string[];
  deadline: string | null;
  priority?: TaskPriority;
  customFields: Record<string, unknown>;
  /** Постановщик: нажавший; у правила — ответственный исходной записи. */
  creatorId: string;
  /** Задача видна только участникам (поручение из конфиденциального письма, #463). */
  confidential?: boolean;
  origin: RecordOrigin;
  /** Связь с исходной задачей (место «связанная задача»). */
  relation?: { kind: 'relates' | 'blocks' | 'precedes' | 'duplicates'; toTaskId: string };
}

/** Незакрытая задача, созданная шагом из записи (защита от повтора, #436). */
export interface StepOpenOrigin {
  taskId: string;
  name: string;
  valueKey: string | null;
}

/**
 * Создатель задач для шагов (#436) — реализует модуль задач. Создание от
 * имени системы в транзакции нажатия: применимость типа (#665), видимость и
 * правила данных — как при обычном создании, кроме прав нажавшего на папку.
 * Происхождение пишется в `record_origins`, не в `tasks.source`.
 */
export interface WorkflowTaskCreator {
  create(tx: TransactionClient, input: StepTaskCreateInput): Promise<{ id: string; name: string }>;
  /** Строка-источник под `FOR UPDATE` (#436): сериализует пару «прочитал
   *  открытые происхождения → создал задачу». У нажатой записи строка уже
   *  залочена движком (повторный лок дешёвый), у записи цикла «для каждой»
   *  её лочит сам шаг — иначе два параллельных нажатия выдали бы дубль.
   *  Письмо — порт корреспонденции (#1109), папка и проект — их строки
   *  под `FOR UPDATE` (реализация — модуль задач). */
  lockSource(tx: TransactionClient, source: { kind: string; id: string }): Promise<void>;
  /** Незакрытые задачи, созданные шагом `stepId` из записи. */
  openOrigins(
    tx: TransactionClient,
    source: { kind: string; id: string },
    stepId: string,
  ): Promise<StepOpenOrigin[]>;
}

export const WORKFLOW_TASK_CREATOR = 'WORKFLOW_TASK_CREATOR';

/** Признак интерактивного шага, который может принимать ввод из окна кнопки (`create_tasks` или `add_registry_row` с формой). */
export function isInteractiveWorkflowStep(step: WorkflowStep): boolean {
  return step.kind === 'create_tasks' || (step.kind === 'add_registry_row' && step.form === true);
}

/**
 * Возвращает множество `id` интерактивных шагов кнопки (`create_tasks` и
 * `add_registry_row { form: true }` с непустым `id`). Используется для
 * валидации `form.steps` в движке переходов и действиях папок (#1109).
 */
export function interactiveWorkflowStepIds(steps: readonly WorkflowStep[]): Set<string> {
  const ids = new Set<string>();
  for (const step of steps) {
    if (isInteractiveWorkflowStep(step) && 'id' in step && step.id) {
      ids.add(step.id);
    }
  }
  return ids;
}
