import type {
  CustomFieldDefinition,
  CustomFieldValue,
  UpdateCustomFieldBody,
} from '@nodus/contracts';
import { checkDefinitionShape, ErrorCode, isCompatibleTypeChange } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { DictionaryReader } from '../../dictionaries/ports/dictionary-reader.port.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import type { RegistryReader } from '../../registries/ports/registry-reader.port.js';
import type { CustomFieldValueValidator } from '../values/value-validator.js';
import {
  adaptDefaultForMultiple,
  assertDefaultUsable,
  assertDictionaryManage,
  assertSettingsUsable,
  normalizeStaticDefault,
} from './definition-guards.js';
import type { FieldDefinitionRow } from './definition.mapper.js';
import type { DefinitionsUsageService } from './definitions-usage.service.js';
import type { DefinitionsRepository } from './definitions.repository.js';

/** Компактный список всех определений для оценки `filterTree` с правилами `cf.*` (#1749). */
export async function loadAllDefinitionsMeta(
  definitions: DefinitionsRepository,
  tx?: TransactionClient,
): Promise<readonly Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'>[]> {
  return (await definitions.list(tx)).map((row) => ({
    id: row.id,
    type: row.type as CustomFieldDefinition['type'],
    settings: (row.settings ?? {}) as CustomFieldDefinition['settings'],
  }));
}

/**
 * Пересобирает `nextType`/`settings`/`defaultValue` от свежего снимка `fresh` под локом
 * реестра, перепроверяет совместимость смены типа, права, справочники и статическое
 * умолчание (устраняет TOCTOU при конкурентных PATCH), а при сужении `multiple: true → false`
 * проверяет > 1 значения и атомарно нормализует `[x] → x` / `[] → null` (#1748).
 */
export async function mergeAndNarrowMultipleInTx(args: {
  tx: TransactionClient;
  fresh: FieldDefinitionRow;
  nextType: CustomFieldDefinition['type'];
  dto: UpdateCustomFieldBody;
  actorId: string;
  permissions?: readonly string[];
  definitions: DefinitionsRepository;
  validator?: CustomFieldValueValidator;
  dictionaries?: DictionaryReader;
  registries?: RegistryReader;
  usageService?: DefinitionsUsageService;
}): Promise<{
  mergedSettings: CustomFieldDefinition['settings'];
  mergedDefault: CustomFieldDefinition['defaultValue'];
  freshDefault: CustomFieldDefinition['defaultValue'];
}> {
  const {
    tx,
    fresh,
    nextType,
    dto,
    actorId,
    permissions,
    definitions,
    validator,
    dictionaries,
    registries,
    usageService,
  } = args;
  if (!isCompatibleTypeChange(fresh.type as CustomFieldDefinition['type'], nextType)) {
    throw new DomainException(
      ErrorCode.CUSTOM_FIELD_TYPE_CHANGE_INCOMPATIBLE,
      'Type change is incompatible with stored values',
      { from: fresh.type, to: nextType },
    );
  }
  const freshSettings = (fresh.settings ?? {}) as CustomFieldDefinition['settings'];
  const mergedSettings: CustomFieldDefinition['settings'] = {
    ...freshSettings,
    ...(dto.settings ?? {}),
  };
  if (permissions !== undefined) {
    assertDictionaryManage(permissions, fresh, nextType, mergedSettings);
  }
  const wasMultiple = freshSettings.multiple === true;
  const nextMultiple = mergedSettings.multiple === true;
  const freshDefault = fresh.defaultValue as CustomFieldDefinition['defaultValue'];
  const rawMergedDefault =
    dto.defaultValue !== undefined
      ? dto.defaultValue
      : adaptDefaultForMultiple(freshDefault, wasMultiple, nextMultiple);

  const txShape = checkDefinitionShape(nextType, mergedSettings, rawMergedDefault);
  if (txShape.length > 0) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Invalid custom field shape', {
      issues: txShape,
    });
  }

  if (dictionaries) {
    await assertSettingsUsable(
      dictionaries,
      nextType,
      mergedSettings.dictionaryId,
      mergedSettings.currencyId,
      mergedSettings.registryId,
      registries,
      {
        currencyId: freshSettings.currencyId,
        registryId: freshSettings.registryId,
      },
      tx,
    );
  }

  const mergedDefault = normalizeStaticDefault(nextType, mergedSettings, rawMergedDefault);
  if (validator && mergedDefault?.kind === 'static') {
    const allDefinitions = mergedSettings.filterTree?.items.length
      ? await loadAllDefinitionsMeta(definitions, tx)
      : undefined;
    const actor: ProjectActor = { id: actorId, permissions: permissions ?? [] };
    await assertDefaultUsable(validator, fresh.id, nextType, mergedSettings, mergedDefault, {
      tx,
      actor,
      ...(allDefinitions ? { allDefinitions } : {}),
    });
  }

  if (wasMultiple && !nextMultiple) {
    if (usageService) {
      const multiCount = await usageService.countMultiValues(fresh, tx);
      if (multiCount > 0) {
        throw new DomainException(
          ErrorCode.CUSTOM_FIELD_MULTIPLE_IN_USE,
          'Cannot disable multiple selection while records have multiple values',
          { count: multiCount },
        );
      }
      await usageService.normalizeSingleValues(fresh.id, tx);
    }
    const rawCompany = fresh.companyValue?.value;
    if (Array.isArray(rawCompany)) {
      if (rawCompany.length > 1) {
        throw new DomainException(
          ErrorCode.CUSTOM_FIELD_MULTIPLE_IN_USE,
          'Cannot disable multiple selection while records have multiple values',
          { count: 1 },
        );
      }
      const normalizedCompany =
        rawCompany.length === 1 ? (rawCompany[0] as CustomFieldValue) : null;
      await definitions.putCompanyValue(fresh.id, normalizedCompany, actorId, tx);
    }
  }

  return { mergedSettings, mergedDefault, freshDefault };
}
