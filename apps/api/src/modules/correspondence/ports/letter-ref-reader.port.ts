import type { InjectionToken } from '@nestjs/common';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { FilterTreeEvalCapability } from '../../../core/ports/filter-tree-eval.port.js';

/**
 * Read-порт писем для ссылок-значений атрибутов (Р5 #631): проверка цели и
 * имя «№ · корреспондент» для значений-ссылок модуля custom-fields, без
 * чтения таблиц писем напрямую (I3). Видимость — существующая проверка
 * круга доступа (#461), переиспользуется, своя не изобретается.
 */
export const LETTER_REF_READER: InjectionToken = 'LETTER_REF_READER';

export interface LetterRefInfo {
  id: string;
  /** «Вх-2026/118 · ПассатПроект» — номер и корреспондент строкой. */
  name: string;
  deleted: boolean;
  /** Регистрационный номер, тема и проект письма (для контекста строк реестра #636). */
  regNumber?: string | null;
  subject?: string;
  projectId?: string | null;
}

export interface LetterRefViewer {
  id: string;
  permissions: readonly string[];
}

export interface LetterRefReader extends FilterTreeEvalCapability {
  /** Письма по id (включая надгробия спама — различие «нет доступа» и
   *  «запись удалена»). При передаче `tx` читает в рамках текущей транзакции. */
  refs(letterIds: readonly string[], tx?: TransactionClient): Promise<LetterRefInfo[]>;

  /** Видимо ли письмо актёру (конфиденциальное — круг доступа + надзор). */
  visibleFor(letterId: string, viewer: LetterRefViewer): Promise<boolean>;

  /** Батч видимости (#641): один набор запросов на пачку.
   *  `includeDeleted` — «было видимо до удаления» для плашки «запись
   *  удалена»; оракула нет — невидимое письмо не входит. */
  visibleForMany(
    letterIds: readonly string[],
    viewer: LetterRefViewer,
    opts?: { includeDeleted?: boolean },
  ): Promise<ReadonlySet<string>>;
}
