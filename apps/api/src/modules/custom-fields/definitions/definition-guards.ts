import type { CustomFieldDefinition, UpdateCustomFieldBody } from '@nodus/contracts';
import {
  checkDefinitionShape,
  ErrorCode,
  isCompatibleTypeChange,
  normalizeCustomFieldValue,
  Permission,
  SystemDictionary,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { DictionaryReader } from '../../dictionaries/ports/dictionary-reader.port.js';
import type { ProcessCatalogReader } from '../../workflows/ports/process-catalog-reader.port.js';
import type { FieldBindingTargetReader } from '../../projects/ports/field-binding-targets.port.js';
import type { RegistryReader } from '../../registries/ports/registry-reader.port.js';
import type { ResourceTypeReader } from '../../calendar/ports/resource-type-reader.port.js';
import { assertNoCounterResourceBindings } from './binding-targets.js';
import {
  assertBindingsUsable,
  createBindings,
  replaceBindings,
} from './definition-bindings-guard.js';
export { assertBindingsUsable, assertNoCounterResourceBindings, createBindings, replaceBindings };
import type { FieldDefinitionRow } from './definition.mapper.js';
import type { DefinitionsRepository } from './definitions.repository.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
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

/** Адаптирует статическое умолчание при переключении `settings.multiple` (`x ↔ [x]`, #1748). */
export function adaptDefaultForMultiple(
  currentDefault: CustomFieldDefinition['defaultValue'],
  wasMultiple: boolean,
  nextMultiple: boolean,
): CustomFieldDefinition['defaultValue'] {
  if (currentDefault?.kind !== 'static' || wasMultiple === nextMultiple) return currentDefault;
  if (nextMultiple && typeof currentDefault.value === 'string') {
    return { kind: 'static', value: [currentDefault.value] };
  }
  if (!nextMultiple && Array.isArray(currentDefault.value) && currentDefault.value.length === 1) {
    return { kind: 'static', value: currentDefault.value[0]! };
  }
  return currentDefault;
}

/** Нормализует статическое умолчание по схеме определения (в т.ч. `.trim()`). */
export function normalizeStaticDefault(
  type: CustomFieldDefinition['type'],
  settings: CustomFieldDefinition['settings'],
  defaultValue: CustomFieldDefinition['defaultValue'],
): CustomFieldDefinition['defaultValue'] {
  if (defaultValue?.kind !== 'static') return defaultValue;
  return {
    kind: 'static',
    value: normalizeCustomFieldValue({ type, settings }, defaultValue.value),
  };
}

/** Статическое умолчание проверяется тем же валидатором, что и значения:
 *  грамматика типа + существование/видимость ссылок + `filterTree`. На создании это
 *  отдельный вызов — id определения ещё нет (#646, #1749). */
export async function assertDefaultUsable(
  validator: CustomFieldValueValidator,
  definitionId: string,
  type: CustomFieldDefinition['type'],
  settings: CustomFieldDefinition['settings'],
  defaultValue: CustomFieldDefinition['defaultValue'],
  opts?: {
    tx?: TransactionClient;
    actor?: ProjectActor;
    allDefinitions?: readonly Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'>[];
  },
): Promise<void> {
  if (defaultValue?.kind !== 'static') return;
  const target = [{ id: definitionId, type, settings }];
  const issues =
    opts?.tx || opts?.actor || opts?.allDefinitions
      ? await validator.validate(
          target,
          { [definitionId]: defaultValue.value },
          opts.tx,
          opts.actor,
          opts.allDefinitions ? { allDefinitions: opts.allDefinitions } : undefined,
        )
      : await validator.validate(target, { [definitionId]: defaultValue.value });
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
  tx?: TransactionClient,
): Promise<void> {
  if (type === 'enum' && dictionaryId) {
    const [dictionary] = await dictionaries.dictionaryRefs([dictionaryId], tx);
    if (!dictionary) {
      throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Dictionary not found', {
        dictionaryId,
      });
    }
  }
  if (type === 'money' && currencyId && currencyId !== allowUnchanged?.currencyId) {
    const [item] = await dictionaries.itemRefs([currencyId], tx);
    const [dictionary] = item ? await dictionaries.dictionaryRefs([item.dictionaryId], tx) : [];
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
    const active = await registries.existsActive(registryId, tx);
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
  const becomesList = nextType === 'enum';
  const wasList = current?.type === 'enum';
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
    resourceTypes?: ResourceTypeReader;
    actor?: ProjectActor;
    allDefinitions?: readonly Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'>[];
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
  const currentSettings = (current.settings ?? {}) as CustomFieldDefinition['settings'];
  const nextSettings = {
    ...currentSettings,
    ...(dto.settings ?? {}),
  };
  let nextDefault =
    dto.defaultValue === undefined
      ? (current.defaultValue as CustomFieldDefinition['defaultValue'])
      : dto.defaultValue;
  if (dto.defaultValue === undefined) {
    nextDefault = adaptDefaultForMultiple(
      nextDefault,
      Boolean(currentSettings.multiple),
      Boolean(nextSettings.multiple),
    );
  }

  const shape = checkDefinitionShape(nextType, nextSettings, nextDefault);
  if (shape.length > 0) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Invalid custom field shape', {
      issues: shape,
    });
  }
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
  const effectiveResourceTypeIds =
    dto.bindings !== undefined
      ? dto.bindings.resourceTypeIds
      : current.bindings.filter((b) => b.targetKind === 'resource_type').map((b) => b.targetId);
  assertNoCounterResourceBindings(nextType, effectiveResourceTypeIds);
  if (dto.bindings !== undefined) {
    if (current.isCompany) {
      throw new DomainException(
        ErrorCode.CUSTOM_FIELD_BINDING_INVALID,
        'Company variable cannot have bindings',
        { reason: 'company' },
      );
    }
    // Архивный тип процесса или ресурса, уже привязанный к атрибуту, не блокирует
    // сохранение полного набора: снять его можно, оставить — тоже (#646, #470).
    const allowArchivedProcessTypeIds = new Set(
      current.bindings
        .filter((binding) => binding.targetKind === 'process_type')
        .map((binding) => binding.targetId),
    );
    const allowArchivedResourceTypeIds = new Set(
      current.bindings
        .filter((binding) => binding.targetKind === 'resource_type')
        .map((binding) => binding.targetId),
    );
    await assertBindingsUsable(ctx.catalog, ctx.targets, dto.bindings, {
      allowArchivedProcessTypeIds,
      allowArchivedResourceTypeIds,
      registries: ctx.registries,
      resourceTypes: ctx.resourceTypes,
    });
  }
  if (nextDefault?.kind === 'static') {
    await assertDefaultUsable(ctx.validator, current.id, nextType, nextSettings, nextDefault, {
      actor: ctx.actor,
      allDefinitions: ctx.allDefinitions,
    });
  }
  return { nextType, nextSettings, nextDefault };
}

/** 409 дубля имени: suggestion существующего — «открыть существующий» (В3). */
export function nameTaken(definitionId: string, name: string): DomainException {
  return new DomainException(ErrorCode.CUSTOM_FIELD_NAME_TAKEN, 'Field name is taken', {
    suggestion: { definitionId, name },
  });
}

export { cleanRemovedFormSlots } from './definition-form-cleanup.js';
