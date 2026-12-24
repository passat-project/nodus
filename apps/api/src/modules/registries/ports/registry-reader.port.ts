import type { InjectionToken } from '@nestjs/common';
import type { AttributeForm, RegistryRef } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { FilterTreeEvalCapability } from '../../../core/ports/filter-tree-eval.port.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';

/**
 * Read-порт реестров для чужих модулей (ADR-0012, #636):
 * custom-fields (привязки, валидация и гидратация ссылок `registry_row`,
 * usage при удалении атрибута), workflows (публикация шагов и правил),
 * views (сохранённые виды страницы реестра).
 */
export const REGISTRY_READER: InjectionToken = 'REGISTRY_READER';

/** Информация о строке реестра для гидратации ссылок `customFieldRefs`. */
export interface RegistryRowRefInfo {
  id: string;
  registryId: string;
  name: string;
}

/** Информация об использовании атрибута в форме реестра (для окна удаления). */
export interface RegistryFormUsageInfo {
  registryId: string;
  name: string;
}

export interface RegistryReader extends FilterTreeEvalCapability {
  /** Активные (или указанные по id) реестры в виде коротких ссылок. */
  listRefs(ids?: readonly string[], tx?: TransactionClient): Promise<RegistryRef[]>;

  /** Существует ли активный (неархивный) реестр. */
  existsActive(id: string, tx?: TransactionClient): Promise<boolean>;

  /** Число строк реестров с заполненным значением указанного атрибута. */
  countRowsWithField(fieldId: string, tx?: TransactionClient): Promise<number>;

  /** Число строк реестров с > 1 значением в массиве атрибута (проверка сужения `multiple`, #1748). */
  countRowsWithMultiField?(fieldId: string, tx?: TransactionClient): Promise<number>;

  /** Нормализует `[x] → x` и удаляет `[]` в строках реестров при сужении `multiple` (#1748). */
  normalizeRowsSingleField?(fieldId: string, tx?: TransactionClient): Promise<void>;

  /** Реестры, в чьей форме строки используется указанный атрибут. */
  listFormsUsingField(fieldId: string, tx?: TransactionClient): Promise<RegistryFormUsageInfo[]>;

  /** Синхронная очистка слотов форм реестров при отвязке/удалении атрибута. */
  removeFieldFromForms(
    fieldId: string,
    registryIds: readonly string[] | null,
    tx: TransactionClient,
  ): Promise<void>;

  /** Проверка существования и видимости строки в указанном реестре для актора. */
  rowVisibleFor(
    rowId: string,
    registryId: string,
    actor: ProjectActor,
    tx?: TransactionClient,
  ): Promise<boolean>;

  /** Батч-проверка видимости строк в указанном реестре для актора (без N+1, #1748). */
  rowsVisibleFor?(
    rowIds: readonly string[],
    registryId: string,
    actor: ProjectActor,
    tx?: TransactionClient,
  ): Promise<ReadonlySet<string>>;

  /** Проверка существования строки в неархивном реестре без actor-фильтра (системная запись шага/формулы). */
  rowExistsInRegistry?(rowId: string, registryId: string, tx?: TransactionClient): Promise<boolean>;

  /** Батч-проверка существования строк в неархивном реестре (trusted, без N+1, #1748). */
  rowsExistInRegistry?(
    rowIds: readonly string[],
    registryId: string,
    tx?: TransactionClient,
  ): Promise<ReadonlySet<string>>;

  /** Батч гидратации ссылок на строки реестров с проверкой прав реестра и контекста. */
  rowRefsFor(
    actor: ProjectActor | undefined,
    rowIds: readonly string[],
    tx?: TransactionClient,
  ): Promise<RegistryRowRefInfo[]>;

  /** Есть ли у пользователя право на просмотр хотя бы одного активного реестра. */
  hasAccessibleRegistry(actor: ProjectActor): Promise<boolean>;

  /** Проверка права просмотра конкретного реестра для актора (views/export/formulas). */
  canViewRegistry(
    registryId: string,
    actor: ProjectActor,
    tx?: TransactionClient,
  ): Promise<boolean>;

  /** Проверка права актора на операцию в неархивном реестре (настройка шагов процессов/видов). */
  canAccessRegistryAction?(
    registryId: string,
    action: 'view' | 'create' | 'edit' | 'delete',
    actor: ProjectActor,
    tx?: TransactionClient,
  ): Promise<boolean>;

  /** Метаданные формы активного реестра для окна дозаполнения шага `add_registry_row` (#557). */
  findFormMeta?(
    registryId: string,
    tx?: TransactionClient,
  ): Promise<{ id: string; name: string; form: AttributeForm } | null>;

  /** Есть ли строки реестров, привязанные к указанной папке структуры (проверяется fail-closed). */
  hasRowsForNode?(nodeId: string, tx?: TransactionClient): Promise<boolean>;

  /** Блокирует строку реестра (`FOR UPDATE`) перед оценкой правил автоматизации. */
  lockRow?(tx: TransactionClient, rowId: string): Promise<void>;
}
