import type {
  CreateCustomFieldBody,
  CustomFieldBindings,
  CustomFieldDefinition,
  UpdateCustomFieldBody,
} from '@nodus/contracts';
import {
  checkDefinitionShape,
  ErrorCode,
  isCompatibleTypeChange,
  Permission,
  SystemDictionary,
} from '@nodus/contracts';

import { DomainException } from '../../../core/errors/domain-exception.js';
import type { DictionaryReader } from '../../dictionaries/ports/dictionary-reader.port.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import type { FieldBindingTargetReader } from '../../projects/ports/field-binding-targets.port.js';
import type { RegistryReader } from '../../registries/ports/registry-reader.port.js';
import { assertTargetsBindable } from './binding-targets.js';
import type { FieldDefinitionRow } from './definition.mapper.js';
import type { DefinitionsRepository } from './definitions.repository.js';
import type { FieldBindingFormCleaner } from '../../projects/ports/field-binding-form-cleaner.port.js';
import type { ProcessTypeFormCleaner } from '../../workflows/ports/process-type-form-cleaner.port.js';
import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { CustomFieldValueValidator } from '../values/value-validator.js';

/**
 * Проверки мутаций реестра атрибутов (#631): предусловия правки определения
 * (смена типа, shape настроек, справочник/валюта, привязки, статическое
 * умолчание) и точечные guard-ы (404 определения, 409 дубля имени, замена
 * привязок). Вынесено из DefinitionsService ради лимита строк файла (I5);
 * зависимости передаются явно, логика прежняя.
 */

/** 404 определения: единая точка загрузки строки для мутаций и чтений. */
export async function requireDefinition(
  definitions: DefinitionsRepository,
  id: string,
): Promise<FieldDefinitionRow> {
  const row = await definitions.findById(id);
  if (!row) throw DomainException.notFound('Custom field not found', { definitionId: id });
  return row;
}

/** Привязки тела создания/правки: цели существуют и живые (Р3). */
export async function assertBindingsUsable(
  catalog: ProcessCatalogReader,
  targets: FieldBindingTargetReader,
  bindings: {
    processTypeIds: readonly string[];
    projectTypeIds: readonly string[];
    nodeKindIds: readonly string[];
    registryIds?: readonly string[];
  },
  opts: { allowArchivedProcessTypeIds?: ReadonlySet<string>; registries?: RegistryReader } = {},
): Promise<void> {
  await assertTargetsBindable(catalog, targets, 'process-type', bindings.processTypeIds, {
    ...(opts.allowArchivedProcessTypeIds
      ? { allowArchived: opts.allowArchivedProcessTypeIds }
      : {}),
  });
  await assertTargetsBindable(catalog, targets, 'project-type', bindings.projectTypeIds);
  await assertTargetsBindable(catalog, targets, 'node-kind', bindings.nodeKindIds);
  if (bindings.registryIds && bindings.registryIds.length > 0) {
    await assertTargetsBindable(catalog, targets, 'registry-kind', bindings.registryIds, {
      registries: opts.registries,
    });
  }
}

const EMPTY_BINDINGS: CustomFieldBindings = {
  processTypeIds: [],
  projectTypeIds: [],
  nodeKindIds: [],
  registryIds: [],
  employeeCard: false,
};

/** Привязки создания (#631): глобальная переменная привязок не имеет —
 *  запрос с ними отвергается 422 (семантика, а не форма запроса). */
export function createBindings(dto: CreateCustomFieldBody): CustomFieldBindings {
  if (!dto.isCompany) return dto.bindings ?? EMPTY_BINDINGS;
  const requested = dto.bindings;
  const bound =
    requested !== undefined &&
    (requested.processTypeIds.length > 0 ||
      requested.projectTypeIds.length > 0 ||
      requested.nodeKindIds.length > 0 ||
      (requested.registryIds?.length ?? 0) > 0 ||
      requested.employeeCard);
  if (bound) {
    throw new DomainException(
      ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
      'Company variable cannot have bindings',
      { reason: 'company' },
    );
  }
  return EMPTY_BINDINGS;
}

/** Замена всех наборов привязок (тело с `bindings`). */
export async function replaceBindings(
  definitions: DefinitionsRepository,
  id: string,
  bindings: {
    processTypeIds: readonly string[];
    projectTypeIds: readonly string[];
    nodeKindIds: readonly string[];
    registryIds?: readonly string[];
  },
  tx: Parameters<DefinitionsRepository['replaceTargets']>[3],
): Promise<void> {
  await definitions.replaceTargets(id, 'process_type', bindings.processTypeIds, tx);
  await definitions.replaceTargets(id, 'project_type', bindings.projectTypeIds, tx);
  await definitions.replaceTargets(id, 'node_kind', bindings.nodeKindIds, tx);
  await definitions.replaceTargets(id, 'registry_kind', bindings.registryIds ?? [], tx);
}

/** Статическое умолчание проверяется тем же валидатором, что и значения:
 *  грамматика типа + существование/видимость ссылок. На создании это
 *  отдельный вызов — id определения ещё нет (#646). */
export async function assertDefaultUsable(
  validator: CustomFieldValueValidator,
  definitionId: string,
  type: CustomFieldDefinition['type'],
  settings: CustomFieldDefinition['settings'],
  defaultValue: CustomFieldDefinition['defaultValue'],
): Promise<void> {
  if (defaultValue?.kind !== 'static') return;
  const issues = await validator.validate([{ id: definitionId, type, settings }], {
    [definitionId]: defaultValue.value,
  });
  if (issues.length > 0) {
    throw new DomainException(ErrorCode.CUSTOM_FIELD_VALUE_INVALID, 'Default value is invalid', {
      issues,
    });
  }
}

/** Справочник списка, валюта денег и реестр ссылки обязаны существовать и быть активными.
 *  BIZ-16: `allowUnchanged` разрешает сохранять неизменённые ссылки на заархивированную
 *  валюту или архивный реестр при правке прочих свойств определения (имя, подсказка, привязки). */
export async function assertSettingsUsable(
  dictionaries: DictionaryReader,
  type: string,
  dictionaryId: string | undefined,
  currencyId: string | null | undefined,
  registryId?: string | undefined,
  registries?: RegistryReader,
  allowUnchanged?: { currencyId?: string | null; registryId?: string },
): Promise<void> {
  if ((type === 'enum' || type === 'multienum') && dictionaryId) {
    const [dictionary] = await dictionaries.dictionaryRefs([dictionaryId]);
    if (!dictionary) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Dictionary not found', {
        dictionaryId,
      });
    }
  }
  if (type === 'money' && currencyId && currencyId !== allowUnchanged?.currencyId) {
    const [item] = await dictionaries.itemRefs([currencyId]);
    const [dictionary] = item ? await dictionaries.dictionaryRefs([item.dictionaryId]) : [];
    if (!item?.isActive || dictionary?.code !== SystemDictionary.CURRENCY) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Currency not found', {
        currencyId,
      });
    }
  }
  if (
    type === 'registry_row' &&
    registryId &&
    registries &&
    registryId !== allowUnchanged?.registryId
  ) {
    const active = await registries.existsActive(registryId);
    if (!active) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Registry not found or archived', {
        registryId,
      });
    }
  }
}

/** id справочника из настроек определения (невалидное — null). */
function dictionaryIdOf(settings: unknown): string | null {
  const id = (settings as { dictionaryId?: unknown } | undefined)?.dictionaryId;
  return typeof id === 'string' ? id : null;
}

/**
 * #604: работа со справочником требует `dictionary.manage` (I8 — сервер не
 * доверяет UI #491). Триггеры: появился/сменился `settings.dictionaryId` или
 * тип переводится в списковое семейство. Правка имени/подсказки/умолчания
 * существующего списка с одним `custom_field.manage` разрешена — контракт
 * #491. Fail-closed: забытый вызывающим список прав = отказ, не обход.
 */
export function assertDictionaryManage(
  permissions: readonly string[],
  current: { type: string; settings: unknown } | null,
  nextType: string,
  nextSettings: unknown,
): void {
  if (permissions.includes(Permission.DICTIONARY_MANAGE)) return;
  const nextDictionaryId = dictionaryIdOf(nextSettings);
  const currentDictionaryId = dictionaryIdOf(current?.settings);
  const becomesList = nextType === 'enum' || nextType === 'multienum';
  const wasList = current?.type === 'enum' || current?.type === 'multienum';
  if (nextDictionaryId !== currentDictionaryId || (becomesList && !wasList)) {
    throw DomainException.forbidden('Dictionary management permission required', {
      permission: Permission.DICTIONARY_MANAGE,
    });
  }
}

/**
 * Проверки правки определения до транзакции: белый список смены типа,
 * shape настроек, справочник/валюта, привязки (глобальной переменной —
 * нельзя), статическое умолчание — валидатором значений. Возвращает
 * следующие тип/настройки/умолчание для записи.
 */
export async function assertUpdateAllowed(
  ctx: {
    validator: CustomFieldValueValidator;
    dictionaries: DictionaryReader;
    catalog: ProcessCatalogReader;
    targets: FieldBindingTargetReader;
    registries?: RegistryReader;
  },
  id: string,
  current: FieldDefinitionRow,
  dto: UpdateCustomFieldBody,
): Promise<{
  nextType: CustomFieldDefinition['type'];
  nextSettings: CustomFieldDefinition['settings'];
  nextDefault: CustomFieldDefinition['defaultValue'];
}> {
  const nextType = dto.type ?? (current.type as CustomFieldDefinition['type']);
  if (!isCompatibleTypeChange(current.type as CustomFieldDefinition['type'], nextType)) {
    throw new DomainException(
      ErrorCode.CUSTOM_FIELD_TYPE_CHANGE_INCOMPATIBLE,
      'Type change is incompatible with stored values',
      { from: current.type, to: nextType },
    );
  }
  const nextSettings = {
    ...(current.settings as CustomFieldDefinition['settings']),
    ...(dto.settings ?? {}),
  };
  const nextDefault =
    dto.defaultValue === undefined
      ? (current.defaultValue as CustomFieldDefinition['defaultValue'])
      : dto.defaultValue;

  const shape = checkDefinitionShape(nextType, nextSettings, nextDefault);
  if (shape.length > 0) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Invalid custom field shape', {
      issues: shape,
    });
  }
  const currentSettings = (current.settings ?? {}) as CustomFieldDefinition['settings'];
  await assertSettingsUsable(
    ctx.dictionaries,
    nextType,
    nextSettings.dictionaryId,
    nextSettings.currencyId,
    nextSettings.registryId,
    ctx.registries,
    {
      currencyId: currentSettings.currencyId,
      registryId: currentSettings.registryId,
    },
  );
  if (dto.bindings !== undefined) {
    if (current.isCompany) {
      throw new DomainException(
        ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
        'Company variable cannot have bindings',
        { reason: 'company' },
      );
    }
    // Архивный тип процесса, уже привязанный к атрибуту, не блокирует
    // сохранение полного набора: снять его можно, оставить — тоже (#646).
    const allowArchivedProcessTypeIds = new Set(
      current.bindings
        .filter((binding) => binding.targetKind === 'process_type')
        .map((binding) => binding.targetId),
    );
    await assertBindingsUsable(ctx.catalog, ctx.targets, dto.bindings, {
      allowArchivedProcessTypeIds,
      registries: ctx.registries,
    });
  }
  if (nextDefault?.kind === 'static') {
    // Факты — из строки, без полной гидратации DTO (#646): нужны только
    // id/type/settings, а mapper.toDto тянет справочники и ссылки.
    const issues = await ctx.validator.validate(
      [{ id: current.id, type: nextType, settings: nextSettings }],
      { [id]: nextDefault.value },
    );
    if (issues.length > 0) {
      throw new DomainException(ErrorCode.CUSTOM_FIELD_VALUE_INVALID, 'Default value is invalid', {
        issues,
      });
    }
  }
  return { nextType, nextSettings, nextDefault };
}

/** 409 дубля имени: suggestion существующего — «открыть существующий» (В3). */
export function nameTaken(definitionId: string, name: string): DomainException {
  return new DomainException(ErrorCode.CUSTOM_FIELD_NAME_TAKEN, 'Field name is taken', {
    suggestion: { definitionId, name },
  });
}

/** Снятие привязки полным набором: слоты форм мест убираются синхронно
 *  (#646), чтобы required-слот удалённого/снятого атрибута не блокировал
 *  создание записи в окне outbox. */
export async function cleanRemovedFormSlots(
  formCleaner: FieldBindingFormCleaner,
  current: FieldDefinitionRow,
  next: CustomFieldBindings,
  actorId: string,
  tx: TransactionClient,
  processTypeCleaner?: ProcessTypeFormCleaner,
  registries?: RegistryReader,
): Promise<void> {
  const removed = current.bindings.filter(
    (binding) =>
      (binding.targetKind === 'project_type' && !next.projectTypeIds.includes(binding.targetId)) ||
      (binding.targetKind === 'node_kind' && !next.nodeKindIds.includes(binding.targetId)),
  );
  for (const binding of removed) {
    await formCleaner.removeFieldFromForm(
      { kind: binding.targetKind as 'project_type' | 'node_kind', id: binding.targetId },
      current.id,
      actorId,
      tx,
    );
  }
  const nextRegistryIds = next.registryIds ?? [];
  const removedRegistries = current.bindings
    .filter((b) => b.targetKind === 'registry_kind' && !nextRegistryIds.includes(b.targetId))
    .map((b) => b.targetId);
  if (removedRegistries.length > 0 && registries) {
    await registries.removeFieldFromForms(current.id, removedRegistries, tx);
  }
  const removedProcessTypes = current.bindings.some(
    (b) => b.targetKind === 'process_type' && !next.processTypeIds.includes(b.targetId),
  );
  if (removedProcessTypes && processTypeCleaner) {
    await processTypeCleaner.removeFieldFromCreationForms(
      current.id,
      actorId,
      tx,
      next.processTypeIds,
    );
  }
}
