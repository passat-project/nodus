import type { InjectionToken } from '@nestjs/common';
import type {
  AuthUser,
  PressEntryResult,
  PressExcludeBody,
  PressReturnBody,
  PressRoundView,
  TransitionFormInput,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { WorkflowActor } from '../../../core/ports/workflow-entity.port.js';
import type { PressCategory } from '../../../core/ports/workflow-press-host.port.js';
import type { OpenRoundSummary } from './press-submittable.js';

/** Данные открытого раунда сбора для вычисления `TaskAwaitingSummary` батчем на список (#2018). */
export interface OpenRoundAwaitingBatchItem {
  stageId: string;
  transitionName: string;
  order: 'parallel' | 'sequential';
  quorum: { kind: 'all' | 'any' | 'count'; min?: number };
  entries: readonly { userId: string; order: number; state: string }[];
}

/** Состояние открытого раунда в батч-чтении для страницы записей (#PERF-01, #1360, #1441, #1440). */
export interface OpenRoundBatchState {
  hasOpenRound: boolean;
  submittableTransitionIds: Set<string>;
  openRound?: OpenRoundSummary | null;
  /** Является ли актор действующим участником открытого раунда (`press_participant`, #1440). */
  inOpenPress?: boolean;
  /** Стадия последнего завершённого раунда с участниками — для окна возврата `pressReturn` (#1441). */
  completedStageId?: string | null;
  /** Участвовал ли актор в последнем завершённом раунде (`press_participant` fallback, #1440). */
  completedStageActorParticipant?: boolean;
}

/**
 * Цикл сбора отметок «Кнопку жмут несколько» (#434, #463) для модулей-
 * владельцев записей: сдача/отзыв отметки, возврат и снятие участников,
 * чтение раунда. Реализация — движок «Процессы» (`workflows/press`); задачи
 * и письма вызывают порт из своих контроллеров и сервисов и передают
 * категорию своей записи. Категория без хоста `WorkflowPressHost` раундов не
 * получает.
 */
export const WORKFLOW_PRESS: InjectionToken = 'WORKFLOW_PRESS';

/** Итог проверки стадии для гардов смены стадии (#434/#705): настроена ли
 *  коллективная кнопка, удалось ли поднять раунд и не пусты ли источники. */
export interface PressStageState {
  /** Коллективная кнопка текущей стадии; null — такой кнопки нет. */
  transitionId: string | null;
  /** Раунд открыт (существующий или только что созданный). */
  roundStarted: boolean;
  /** Кнопка настроена, но источники не дали участников — кворум невозможен. */
  emptySources: boolean;
}

export interface WorkflowPress {
  /** Старт раунда при входе записи в стадию с коллективной кнопкой. */
  ensureForStage(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    options?: {
      notify?: boolean;
      actorId?: string | null;
      /** Возврат в статус с коллективной кнопкой (#434, В2): кого вернуть. */
      returnUserIds?: readonly string[];
    },
  ): Promise<PressStageState>;

  /** Запись удалена: открытый раунд закрывается. */
  cancelForRecord(tx: TransactionClient, category: PressCategory, recordId: string): Promise<void>;

  /** Снятие участника из открытого раунда при изменении состава записи (#965). */
  syncRemoved(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    userIds: readonly string[],
    actor: WorkflowActor,
    reason?: string,
    options?: { skipAutoComplete?: boolean },
  ): Promise<void>;

  /** Добавленный участник входит в открытый раунд отметкой «ждём». */
  syncAdded(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    userId: string,
  ): Promise<void>;

  /** Результат сохранён в карточке — обновляем проекцию в отметке автора (#965). */
  syncResult(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    userId: string,
    result: PressEntryResult,
  ): Promise<void>;

  /** Есть ли открытый раунд (fallback коллективной кнопки в движке). При передаче
   *  `stageId` игнорирует раунд на паузе от другой стадии (W3-17). */
  hasOpenRound(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    stageId?: string,
  ): Promise<boolean>;

  /** Является ли актор действующим участником открытого раунда (`waiting |
   *  pressed | returned`, #464) — для условия `press_participant`. Если
   *  передан `stageId` и открытого раунда нет, проверяет также последний
   *  завершённый раунд этой же стадии (fallback после отката SAVEPOINT). */
  isParticipantInOpenRound(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    actorId: string,
    stageId?: string,
  ): Promise<boolean>;

  /** Коллективная кнопка, которую актор вправе нажать сейчас. При передаче
   *  `stageId` игнорирует раунд на паузе от другой стадии (W3-17). */
  submittableTransitionIds(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    actorId: string,
    stageId?: string,
  ): Promise<Set<string>>;

  /** Батч-состояние открытых раундов для страницы записей (PERF-01): 1 SQL вместо 2×N. */
  openRoundStatesBatch?(
    tx: TransactionClient,
    category: PressCategory,
    recordIds: readonly string[],
    actorId: string,
  ): Promise<Map<string, OpenRoundBatchState>>;

  /** Батч открытых раундов для построения сводки ожидающих `TaskAwaitingSummary` (#2018): 1 SQL на страницу. */
  openRoundsAwaitingBatch?(
    tx: TransactionClient | undefined,
    category: PressCategory,
    recordIds: readonly string[],
  ): Promise<Map<string, OpenRoundAwaitingBatchItem>>;

  /** Раунд текущей стадии для карточки (после кворума — последний). */
  viewForRecord(
    category: PressCategory,
    recordId: string,
    stageId: string,
    viewerId: string,
    canManage?: boolean,
    tx?: TransactionClient,
  ): Promise<PressRoundView | null>;

  /** Последний раунд без привязки к стадии — ответ нажавшему. */
  latestView(
    viewerId: string,
    category: PressCategory,
    recordId: string,
  ): Promise<PressRoundView | null>;

  /** Записи категории с отметкой открытого раунда — ветка видимости. */
  waitingRecordIds(category: PressCategory, userId: string): Promise<string[]>;

  submit(
    user: AuthUser,
    category: PressCategory,
    recordId: string,
    input: TransitionFormInput,
  ): Promise<PressRoundView | null>;

  withdraw(
    user: AuthUser,
    category: PressCategory,
    recordId: string,
  ): Promise<PressRoundView | null>;

  returnEntries(
    user: AuthUser,
    category: PressCategory,
    recordId: string,
    body: PressReturnBody,
  ): Promise<PressRoundView | null>;

  excludeEntries(
    user: AuthUser,
    category: PressCategory,
    recordId: string,
    body: PressExcludeBody,
  ): Promise<PressRoundView | null>;
}
