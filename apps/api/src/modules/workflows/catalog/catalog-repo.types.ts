import type {
  PressConfig,
  TaskTemplateBody,
  TransitionForm,
  WorkflowTransitionRules,
} from '@nodus/contracts';

import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';

/** Данные стадии для создания/обновления системным каталогом. */
export interface CatalogStageData {
  name: string;
  color: string;
  sortOrder: number;
  systemState: string;
  outcome: string | null;
  resultIssued: boolean;
  readOnlyFields: string[];
  isInitial: boolean;
}

/** Строка типа процесса (полная модель — как create/findUnique). */
export type CatalogProcessTypeRow = NonNullable<
  Awaited<ReturnType<TransactionClient['processType']['findUnique']>>
>;

/** Данные перехода системного каталога. */
export interface CatalogTransitionData {
  name: string;
  fromStageId: string | null;
  toStageId: string;
  display: string;
  intent: string;
  sortOrder: number;
  rules: WorkflowTransitionRules;
  form: TransitionForm;
  press: PressConfig | null;
}

/** Действие маршрута (#633): `stageId: null` — «в любом статусе». */
export interface CatalogActionData {
  name: string;
  stageId: string | null;
  display: string;
  sortOrder: number;
  rules: WorkflowTransitionRules;
  form: TransitionForm;
}

/** Шаблон задачи типа (#436): id детерминирован от кодов каталога. */
export interface CatalogTemplateData {
  id: string;
  typeId: string;
  sortOrder: number;
  body: TaskTemplateBody;
}

/** Приводит `rules`, `form` и `press` перехода/действия к `Prisma.InputJsonValue`. */
export function catalogJsonFields<
  T extends {
    rules: WorkflowTransitionRules;
    form: TransitionForm;
    press?: PressConfig | null;
  },
>(data: T) {
  const { press, ...rest } = data;
  return {
    ...rest,
    rules: rest.rules as Prisma.InputJsonValue,
    form: rest.form as unknown as Prisma.InputJsonValue,
    ...(press === undefined
      ? {}
      : { press: press === null ? Prisma.DbNull : (press as unknown as Prisma.InputJsonValue) }),
  };
}

/** Патч конфигурации типа процесса при системном посеве (ADR-0021, #638). */
export interface CatalogTypeConfigPatch {
  excludedProjectTypeIds?: readonly string[];
  defaultTabs?: readonly unknown[];
}

/** Безопасно объединяет существующий JSONB `process_types.config` с патчем системного каталога. */
export function mergeTypeConfigPatch(
  rawConfig: unknown,
  patch: CatalogTypeConfigPatch,
): Prisma.InputJsonValue {
  const current =
    rawConfig && typeof rawConfig === 'object' && !Array.isArray(rawConfig)
      ? { ...(rawConfig as Record<string, unknown>) }
      : {};
  if (patch.excludedProjectTypeIds !== undefined) {
    const curCreation =
      current.creation && typeof current.creation === 'object' && !Array.isArray(current.creation)
        ? { ...(current.creation as Record<string, unknown>) }
        : {};
    current.creation = {
      ...curCreation,
      excludedProjectTypeIds: [...patch.excludedProjectTypeIds],
    };
  }
  if (patch.defaultTabs !== undefined) {
    current.defaultTabs = [...patch.defaultTabs];
  }
  return current as Prisma.InputJsonValue;
}
