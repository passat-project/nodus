import type { ProjectCompositionInput, TransitionFormInput } from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import type { WorkflowActor } from '../../../../core/ports/workflow-entity.port.js';
import type { ConditionHost } from '../../../custom-fields/ports/condition-records.port.js';
import type { TransitionChoice } from '../../ports/workflow-engine.port.js';
import type { ConditionBatchCache } from '../conditions/evaluator.service.js';
import type { CreateTasksInput } from './create-tasks-step.js';

/** Перевод записи шагом: движок исполняет кнопку цели от имени системы. */
export type StepTransitionFn = (
  tx: TransactionClient,
  record: { kind: 'task' | 'letter' | 'project'; id: string },
  choice: TransitionChoice,
  opts: {
    form?: TransitionFormInput;
    depth: number;
    runSteps: boolean;
    chain?: number;
    budget?: { opsRemaining: number };
    sharedCache?: ConditionBatchCache;
  },
) => Promise<void>;

/** Кнопка-хозяин шагов (или правило #448). */
export type StepOwner =
  | { kind: 'button'; buttonKind: 'transition' | 'action'; id: string; name: string }
  | { kind: 'rule'; id: string; name: string };

/** Контекст одного запуска исполнителя шагов `StepRunner`. */
export interface StepRunContext {
  /** Запись, у которой нажали кнопку (для вложенных — запись цикла). */
  host: ConditionHost;
  /** Исходная запись-триггер всей цепочки шагов (сохраняется внутри `for_each`, #557). */
  triggerHost?: ConditionHost;
  /** Разделяемое состояние цепочки шагов (передача созданной задачи в следующий шаг, #557). */
  state?: { lastCreatedTask?: { id: string; name: string } };
  /** Общий кэш справочников (`definitions`, `typeStages`) на всю транзакцию запуска шагов. */
  sharedCache?: ConditionBatchCache;
  /** Сквозной счётчик оставшихся операций на весь запуск (общий для вложенных `for_each`). */
  budget?: { opsRemaining: number };
  /** Нажавший; у правила — его владелец. */
  actor: WorkflowActor;
  /** Системное чтение хоста формулами (правила #448 и вложенные шаги `for_each`). */
  trustHost?: boolean;
  owner: StepOwner;
  /** Глубина каскада «перевод → шаги цели». */
  depth: number;
  /** Глубина цепочки правил (#448/#1108): сколько правил подряд привело к
   *  изменению; `depth` кнопок — отдельный каскад. */
  chain?: number;
  /** «Запись события» правила (#463): задача, созданная из хозяина. */
  eventRecord?: { kind: 'task'; id: string };
  /** Окно дозаполнения шагов создания задач (#436) — только у нажатой кнопки. */
  inputs?: Readonly<Record<string, CreateTasksInput>>;
  /** Ввод элемента формы «Состав проекта» (#468) — только у кнопок проекта. */
  projectComposition?: ProjectCompositionInput;
  transition: StepTransitionFn;
}

/** Что сделал шаг — журнал запусков правил (#448) и тесты. */
export interface StepReportEntry {
  step: string;
  kind: string;
  skipped: boolean;
  records: { kind: string; id: string }[];
}
