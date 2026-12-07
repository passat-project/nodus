import type { InjectionToken } from '@nestjs/common';
import type {
  AutomationVia,
  CustomFieldValue,
  RegistryRowFilterOp,
  RegistryRowStepScope,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/**
 * Порт записи и удаления строк реестров из шагов каталога процессов (#634/#636):
 * - `addRowFromStep` — шаг «добавить строку в реестр» (с контекстом и счётчиком);
 * - `updateMatchingRowsFromStep` — шаг «изменить найденную строку» (по ссылке или поиску);
 * - `deleteMatchingRowsFromStep` — шаг «удалить найденную строку» (по ссылке или поиску).
 */
export const REGISTRY_STEP_WRITER: InjectionToken = 'REGISTRY_STEP_WRITER';

export interface StepRegistryRowContext {
  hostKind: 'task' | 'letter' | 'project' | 'node';
  hostId: string;
  projectId: string | null;
  nodeId: string | null;
  taskId: string | null;
  letterId: string | null;
  actorId: string;
  /** Права актора из токена — для проверки видимости не-формульных ссылок (#636). */
  actorPermissions?: readonly string[];
  via: AutomationVia;
}

/** Вычисленное условие поиска строки реестра (значение уже посчитано формулой/актором). */
export interface StepRegistryRowFilter {
  fieldId: string;
  op: RegistryRowFilterOp;
  value?: CustomFieldValue | null;
}

/** Критерий поиска строк реестра для шагов обновления и удаления. */
export interface StepRegistryRowLookup {
  registryId: string;
  scope: RegistryRowStepScope;
  /** Конкретный UUID строки, взятый из поля-ссылки (`scope === 'ref_field'`). */
  refRowId?: string | null;
  where: readonly StepRegistryRowFilter[];
  match: 'latest' | 'all';
  context: StepRegistryRowContext;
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
      /** Значения, вычисленные самим шагом (`step.writes`). */
      values: Record<string, CustomFieldValue>;
      /** Ручной ввод пользователя из окна шага (`form: true`): фильтруется по видимым слотам формы реестра. */
      userValues?: Record<string, CustomFieldValue>;
      /** Поля, зарезервированные за `step.writes` (запрещены для переопределения из `userValues`). */
      lockedFieldIds?: readonly string[];
      context: StepRegistryRowContext;
      /** Поля, значения которых реально вычислены формулой/ссылкой шага (системная проверка существования). */
      trustedFieldIds?: readonly string[];
    },
  ): Promise<StepRegistryRowResult>;

  /** Найти и обновить строки реестра по ссылке или условиям (`latest` / `all`). */
  updateMatchingRowsFromStep(
    tx: TransactionClient,
    params: StepRegistryRowLookup & {
      values: Record<string, CustomFieldValue | null>;
      /** Поля, значения которых вычислены формулой шага (системная проверка существования). */
      trustedFieldIds?: readonly string[];
    },
  ): Promise<StepRegistryRowResult[]>;

  /** Найти и удалить строки реестра по ссылке или условиям (`latest` / `all`). */
  deleteMatchingRowsFromStep(
    tx: TransactionClient,
    params: StepRegistryRowLookup,
  ): Promise<StepRegistryRowResult[]>;
}
