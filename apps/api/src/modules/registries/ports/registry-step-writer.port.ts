import type { InjectionToken } from '@nestjs/common';
import type { AutomationVia, ConditionPredicate, CustomFieldValue } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Порт записи строк реестров из шагов каталога процессов (#634/#636):
 * - `addRowFromStep` — шаг «добавить строку в реестр» (с контекстом и счётчиком);
 * - `updateMatchingRowsFromStep` — шаг «изменить найденную строку» (поиск по рамке и условию).
 */
export const REGISTRY_STEP_WRITER: InjectionToken = 'REGISTRY_STEP_WRITER';

export interface StepRegistryRowContext {
  hostKind: 'task' | 'letter' | 'node';
  hostId: string;
  projectId: string | null;
  nodeId: string | null;
  taskId: string | null;
  letterId: string | null;
  actorId: string;
  via: AutomationVia;
}

export interface StepRegistryRowResult {
  id: string;
  title: string;
}

export interface RegistryStepWriter {
  /** Создать строку реестра из шага кнопки/правила (выдаёт номер, эмитит `registry.row_created`). */
  addRowFromStep(
    tx: TransactionClient,
    params: {
      registryId: string;
      values: Record<string, CustomFieldValue>;
      context: StepRegistryRowContext;
    },
  ): Promise<StepRegistryRowResult>;

  /** Найти и обновить неаннулированные строки реестра по рамке и условиям (`latest` или `all`). */
  updateMatchingRowsFromStep(
    tx: TransactionClient,
    params: {
      registryId: string;
      scope: 'self' | 'folder' | 'project';
      where: readonly ConditionPredicate[];
      match: 'latest' | 'all';
      values: Record<string, CustomFieldValue | null>;
      context: StepRegistryRowContext;
    },
  ): Promise<StepRegistryRowResult[]>;
}
