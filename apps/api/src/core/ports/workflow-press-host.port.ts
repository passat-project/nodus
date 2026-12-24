import type { InjectionToken } from '@nestjs/common';
import type {
  AuthUser,
  PressConfig,
  PressEntryResult,
  PressSource,
  TransitionForm,
  TransitionFormInput,
} from '@nodus/contracts';

import type { TransactionClient } from '../database/transaction-runner.js';

/**
 * Хост сбора отметок «Кнопку жмут несколько» (#434, #463): всё, что движок
 * «Процессов» должен знать о записи модуля-владельца. Цикл раунда живёт в
 * движке (`workflows/press`), задачные/письменные детали — в реализациях
 * категории: блокировки, права, роли и видимость, личные эффекты сдачи,
 * события своей категории.
 *
 * Регистрация — `DiscoveryService` по статическому маркеру
 * `static readonly pressCategory` (тот же приём, что адаптеры сущностей
 * `workflowCategory`): категория без хоста просто не получает раундов.
 */
export const WORKFLOW_PRESS_HOSTS: InjectionToken = 'WORKFLOW_PRESS_HOSTS';

/** Категория сущности движка маршрутов, у которой бывает сбор отметок. */
export type PressCategory = 'task' | 'letter';

/** Запись сбора: что нужно движку для раунда и видимости. */
export interface PressRecord {
  id: string;
  stageId: string;
  workflowId: string;
  typeId: string;
  projectId: string | null;
  creatorId: string | null;
  /** Состояние записи: «paused» — пауза сохраняет открытый раунд (задачи);
   *  у категории без паузы — её обычное открытое состояние. */
  systemState: string;
  /** Автор явно включён в сбор (например, соисполнителем задачи #965):
   *  сильнее настройки `excludeAuthor`. */
  creatorIncludedExplicitly?: boolean;
}

/** Участники раунда — для адресации событий прогресса. */
export interface PressRoundRef {
  entries: readonly { userId: string }[];
}

/** Личные эффекты сдачи записи: время и вложения итога. */
export interface PressSubmitEffects {
  timeEntryId: string | null;
  /** Число вложений закреплённых сообщений; null — считать нечего. */
  fileCount: number | null;
}

/** События сбора своей категории (задача: `task.press_*`, письмо — свои). */
export interface PressHostEvents {
  /** Прогресс раунда перечитать (задача: `task.updated` с `fields:['press']`). */
  updated(
    tx: TransactionClient,
    record: PressRecord,
    actorId: string,
    round: PressRoundRef,
    config: Pick<PressConfig, 'sources'>,
  ): Promise<void>;

  /** Сдача отметки в чат малых раундов. */
  submitted(
    tx: TransactionClient,
    record: PressRecord,
    actorId: string,
    transitionName: string,
    result: PressEntryResult,
    pressed: number,
    total: number,
  ): Promise<void>;

  /** Возврат на доработку: личное уведомление каждому. */
  returned(
    tx: TransactionClient,
    record: PressRecord,
    actorId: string,
    round: PressRoundRef & { transitionName: string },
    userIds: string[],
    reason: string,
    broadcast: boolean,
  ): Promise<void>;

  /** Кворум собран, но проверки кнопки не прошли (В1). */
  completionBlocked(
    tx: TransactionClient,
    record: PressRecord,
    actorId: string | null,
    round: { transitionName: string },
    reasons: string[],
  ): Promise<void>;

  /** Старт адресного раунда: «Вам нужно сдать результат». */
  started(
    tx: TransactionClient,
    record: PressRecord,
    payload: {
      transitionName: string;
      participantIds: string[];
      broadcast: boolean;
      actorId: string | null;
    },
  ): Promise<void>;
}

/** Тексты категории, которые движок кладёт в отметки и уведомления. */
export interface PressHostReasons {
  /** Причина снятия в прошлом цикле при возврате в статус. */
  excluded: string;
  /** Причина возврата выбранному участнику нового цикла. */
  returned: string;
  /** Причина авто-снятия деактивированного сотрудника. */
  deactivated: string;
  /** Уведомление ответственному: кворум собран снятием. */
  quorumAfterRemoval: string;
  /** Подписи причин отказа кнопки (`details.reasons[].kind`). */
  gateLabels: Readonly<Record<string, string>>;
}

export interface WorkflowPressHost {
  readonly category: PressCategory;
  readonly events: PressHostEvents;
  readonly reasons: PressHostReasons;

  /** Канонический порядок блокировок категории (задача: проект → задача). */
  lockForPress(tx: TransactionClient, recordId: string): Promise<PressRecord>;

  /** Запись без блокировки; null — записи нет. */
  record(tx: TransactionClient, recordId: string): Promise<PressRecord | null>;

  /** Право управлять сбором (возврат/снятие). */
  canManage(tx: TransactionClient, record: PressRecord, user: AuthUser): Promise<boolean>;

  /** Люди источника категории; null — источник общий (движок решает сам). */
  sourcePeople(
    tx: TransactionClient,
    record: PressRecord,
    source: PressSource,
  ): Promise<string[] | null>;

  /** Видимость категории: кого нельзя притягивать в раунд (конфиденциальность). */
  visibleOnly(tx: TransactionClient, record: PressRecord, userIds: string[]): Promise<string[]>;

  /** Живые записи маршрута в указанных стадиях — старт сбора после публикации. */
  liveIdsInStages(
    workflowId: string,
    stageIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<string[]>;

  /** Кнопки с открытыми раундами в маршруте — защита публикации (#434, В4). */
  openTransitionIdsForWorkflow(workflowId: string, tx?: TransactionClient): Promise<string[]>;

  /** Записи, которые держат кнопку открытым раундом (номер и название). */
  openRecordsForWorkflow(
    workflowId: string,
    tx?: TransactionClient,
  ): Promise<{ transitionId: string; number: number; title: string }[]>;

  /** Личные эффекты сдачи: время и проверка сообщений итога. `existingTimeEntryId` —
   *  прежняя запись времени этой отметки (при пересдаче после `returned`, W3-16). */
  submitEffects?(
    tx: TransactionClient,
    record: PressRecord,
    user: AuthUser,
    input: TransitionFormInput,
    form: TransitionForm,
    existingTimeEntryId?: string | null,
  ): Promise<PressSubmitEffects>;

  /** Личные эффекты отзыва: снять запись времени отметки. */
  withdrawEffects?(
    tx: TransactionClient,
    record: PressRecord,
    user: AuthUser,
    entry: { timeEntryId: string | null },
  ): Promise<void>;
}

/** Реестр хостов по категории (DiscoveryService, как адаптеры движка). */
export interface WorkflowPressHosts {
  get(category: string): WorkflowPressHost;
  has(category: string): boolean;
}
