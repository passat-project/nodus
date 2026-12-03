import type { InjectionToken } from '@nestjs/common';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type {
  FormulaRecordData,
  RecordReadOptions,
} from '../../custom-fields/ports/record-values.port.js';

/**
 * Порт чтения строк реестров для движка формул (#632/#636) и общей выборки (#635):
 * - `record` — читает одну строку реестра (как хост или цель `ref_field`);
 * - `rowsInScope` — возвращает строки реестра в рамке (`all` | `project` | `folder` | `self`),
 *   используется ВПР (`registry_lookup`) и субъектом `registry_rows` общей выборки.
 */
export const REGISTRY_FORMULA_VALUES: InjectionToken = 'REGISTRY_FORMULA_VALUES';

export interface RegistryLookupHostContext {
  hostKind: 'task' | 'letter' | 'node' | 'project' | 'registry_row';
  hostId: string;
  projectId: string | null;
  nodeId: string | null;
}

/** Расширенные опции чтения строк реестра: `unrestricted` — только для честного квантора #635. */
export interface RegistryFormulaReadOptions extends RecordReadOptions {
  /** Честный квантор общей выборки (#635): читает строки активного реестра без actor-фильтра. */
  unrestricted?: boolean;
  /** Изоляция проекта для `unrestricted` при `scope: 'all'` (без чужих проектов и конфиденциальных контекстов). */
  isolateHostProject?: boolean;
}

export interface RegistryFormulaValues {
  /** Одна строка реестра в формате `FormulaRecordData`; невидимая → null. */
  record(
    rowId: string,
    opts?: RegistryFormulaReadOptions,
    tx?: TransactionClient,
  ): Promise<FormulaRecordData | null>;

  /** Строки реестра в указанной рамке (по возрастанию createdAt). */
  rowsInScope(
    registryId: string,
    scope: 'self' | 'folder' | 'project' | 'all',
    host: RegistryLookupHostContext,
    opts?: RegistryFormulaReadOptions & { limit?: number },
    tx?: TransactionClient,
  ): Promise<FormulaRecordData[]>;
}
