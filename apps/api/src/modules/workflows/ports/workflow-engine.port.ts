import type {
  ProcessCategory,
  ProcessType,
  TransitionFormInput,
  TransitionWindowAccess,
  WorkflowAction,
  WorkflowTransition,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type {
  WorkflowActivePress,
  WorkflowActor,
  WorkflowEntityStage,
} from '../../../core/ports/workflow-entity.port.js';

/** Чем выбран переход: кнопкой, колонкой глобальной доски или колонкой
 *  «Моего плана» (системное состояние + итог; закрытая колонка «Завершённые»
 *  не подменяется «Отменой», #402). */
export type TransitionChoice =
  { transitionId: string } | { stageId: string } | { systemState: string; outcome: string | null };

/** Итог выполнения перехода: целевая стадия и строка журнала (#380). */
export interface TransitionExecution {
  stage: WorkflowEntityStage;
  recordId: string;
  /** Номера, выданные пост-функциями `assign_number {fieldId}` этого
   *  нажатия (#630): только новые — поле с номером кнопка не меняет. */
  assignedNumbers?: { fieldId: string; display: string }[];
}

/**
 * Порт движка маршрутов для модулей-владельцев сущностей (ADR-0012,
 * ADR-0024): доступные переходы и выполнение — В ТРАНЗАКЦИИ ВЫЗЫВАЮЩЕГО.
 * Движок сам ведёт порядок «замок → субъект → условия → гейты → обход →
 * применение адаптером»; чужие таблицы не пишет, журнал переходов добавит
 * #380 в эту же точку.
 */
export const WORKFLOW_ENGINE = Symbol('WORKFLOW_ENGINE');

export interface WorkflowEnginePort {
  /** Блокировка записи на транзакцию (#463): правило берёт её ДО проверки
   *  условий — два одновременных события одной записи сериализуются, и
   *  второе видит уже новый статус, а не падает на переходе. */
  lock(tx: TransactionClient, entityId: string, category: ProcessCategory): Promise<void>;

  /** От кого ждут кнопку (#463, ADR-0026 п.2): люди ролей кнопок-переходов
   *  «действие» текущего статуса и ожидающие отметки сбора; право держателя
   *  не даёт. Вход проекции «требует моего действия». */
  awaiting(tx: TransactionClient, entityId: string, category: ProcessCategory): Promise<string[]>;

  /** Кнопки маршрута, доступные актору (условия «кто» пройдены; гейты —
   *  с причинами блокировки). */
  available(
    tx: TransactionClient,
    entityId: string,
    category: ProcessCategory,
    actor: WorkflowActor,
  ): Promise<WorkflowTransition[]>;

  /** Действия статуса без смены статуса (#633) — панель процесса карточки. */
  availableActions(
    tx: TransactionClient,
    entityId: string,
    category: ProcessCategory,
    actor: WorkflowActor,
  ): Promise<WorkflowAction[]>;

  /** Батч-вычисление переходов, действий и доступных коллективных кнопок для страницы (PERF-01). */
  availableBundleBatch?(
    tx: TransactionClient,
    entityIds: readonly string[],
    category: ProcessCategory,
    actor: WorkflowActor,
  ): Promise<
    Map<
      string,
      {
        transitions: WorkflowTransition[];
        actions: WorkflowAction[];
        pressTransitionIds: ReadonlySet<string>;
        /** Сводка открытого раунда коллективной кнопки текущей стадии (#1360). */
        activePress?: WorkflowActivePress | null;
        /** Права актора на заполнение разделов окна перехода (#1441). */
        windowAccess?: TransitionWindowAccess;
        /** Стадия последнего завершённого раунда сбора — возврат открывает окно `pressReturn` (#1441). */
        completedPressStageId?: string | null;
      }
    >
  >;

  /** Выполнить переход: замок, условия, форма окна, гейты (обход — флаг +
   *  причина), смена стадии адаптером, запись журнала. Возвращает целевую
   *  стадию и id строки журнала. */
  execute(
    tx: TransactionClient,
    entityId: string,
    category: ProcessCategory,
    actor: WorkflowActor,
    choice: TransitionChoice,
    opts?: {
      override?: boolean;
      reason?: string;
      form?: TransitionFormInput;
      /** Человек подтвердил номер с пустой вставкой (#630). */
      confirmEmptyNumberParts?: boolean;
      /** Завершение раунда сбора (#434): разрешает коллективную кнопку и
       *  обходит обычные условия «кто» — кворум уже собран. Гейты остаются. */
      pressCompletion?: boolean;
      /** Идентификатор последнего сдавшего участника при закрытии кворума снятием. */
      lastPressedUserId?: string;
      /** Перевод шагом кнопки или правилом (#634): от имени системы.
       *  `chain` — наследованная глубина цепочки правил (защита от цикла при `runSteps: true`),
       *  `budget`/`sharedCache` — сквозной бюджет операций и кэш справочников в каскаде. */
      automation?: {
        depth: number;
        runSteps: boolean;
        chain?: number;
        budget?: { opsRemaining: number };
        sharedCache?: unknown;
      };
      /** Дополнительные внешние гейты, обойдённые до вызова движка (например `scheme_milestone`, #38 п.12). */
      extraOverriddenGates?: readonly string[];
    },
  ): Promise<TransitionExecution>;

  /** Нажатие действия (#633, CTR-04): окно, обход гейта, подтверждение пустых вставок номера. */
  pressAction(
    tx: TransactionClient,
    entityId: string,
    category: ProcessCategory,
    actor: WorkflowActor,
    actionId: string,
    opts?: {
      form?: TransitionFormInput;
      override?: boolean;
      reason?: string;
      confirmEmptyNumberParts?: boolean;
    },
  ): Promise<{
    actionName: string;
    stageName: string;
    recordId: string;
    fields: Record<string, unknown>;
    commentLabel?: string;
    result?: { resultId: string; fileCount: number; messageCount: number };
    /** Пройденные обходом проверки и причина (для истории действия, #856). */
    overriddenGates?: string[];
    overrideReason?: string;
    /** Действие нажато в обход условий «кто» по админскому праву (#856). */
    adminBypass?: boolean;
  }>;
}

/** Тип процесса с маршрутом — то, что нужно модулю-владельцу для создания
 *  сущности и смены типа (маршрут типа всегда один — схема «тип → маршрут»). */
export type ProcessTypeWithWorkflow = ProcessType;
