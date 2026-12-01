import type { InjectionToken } from '@nestjs/common';
import type {
  AuthUser,
  PressExcludeBody,
  PressReturnBody,
  PressRoundView,
  TransitionFormInput,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { PressCategory } from '../../../core/ports/workflow-press-host.port.js';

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

  /** Снятие участника при открытом раунде запрещено (#434, security). */
  assertCanRemove(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    userIds: readonly string[],
  ): Promise<void>;

  /** Добавленный участник входит в открытый раунд отметкой «ждём». */
  syncAdded(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    userId: string,
  ): Promise<void>;

  /** Есть ли открытый раунд (fallback коллективной кнопки в движке). */
  hasOpenRound(tx: TransactionClient, category: PressCategory, recordId: string): Promise<boolean>;

  /** Является ли актор действующим участником открытого раунда (`waiting |
   *  pressed | returned`, #464) — для условия `press_participant`. */
  isParticipantInOpenRound(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    actorId: string,
  ): Promise<boolean>;

  /** Коллективная кнопка, которую актор вправе нажать сейчас. */
  submittableTransitionIds(
    tx: TransactionClient,
    category: PressCategory,
    recordId: string,
    actorId: string,
  ): Promise<Set<string>>;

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
