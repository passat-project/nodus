import type {
  CustomFieldDefinition,
  CustomFieldValue,
  UpdateCustomFieldBody,
} from '@nodus/contracts';
import { checkDefinitionShape, ErrorCode } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { adaptDefaultForMultiple } from './definition-guards.js';
import type { FieldDefinitionRow } from './definition.mapper.js';
import type { DefinitionsUsageService } from './definitions-usage.service.js';
import type { DefinitionsRepository } from './definitions.repository.js';

/** Компактный список всех определений для оценки `filterTree` с правилами `cf.*` (#1749). */
export async function loadAllDefinitionsMeta(
  definitions: DefinitionsRepository,
): Promise<readonly Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'>[]> {
  return (await definitions.list()).map((row) => ({
    id: row.id,
    type: row.type as CustomFieldDefinition['type'],
    settings: (row.settings ?? {}) as CustomFieldDefinition['settings'],
  }));
}

/**
 * Пересобирает `settings`/`defaultValue` от свежего снимка `fresh` под локом реестра
 * и при сужении `multiple: true → false` проверяет > 1 значения и атомарно нормализует
 * `[x] → x` / `[] → null` во всех модулях и глобальном значении компании (#1748).
 */
export async function mergeAndNarrowMultipleInTx(args: {
  tx: TransactionClient;
  fresh: FieldDefinitionRow;
  nextType: CustomFieldDefinition['type'];
  dto: UpdateCustomFieldBody;
  actorId: string;
  definitions: DefinitionsRepository;
  usageService?: DefinitionsUsageService;
}): Promise<{
  mergedSettings: CustomFieldDefinition['settings'];
  mergedDefault: CustomFieldDefinition['defaultValue'];
  freshDefault: CustomFieldDefinition['defaultValue'];
}> {
  const { tx, fresh, nextType, dto, actorId, definitions, usageService } = args;
  const freshSettings = (fresh.settings ?? {}) as CustomFieldDefinition['settings'];
  const mergedSettings: CustomFieldDefinition['settings'] = {
    ...freshSettings,
    ...(dto.settings ?? {}),
  };
  const wasMultiple = freshSettings.multiple === true;
  const nextMultiple = mergedSettings.multiple === true;
  const freshDefault = fresh.defaultValue as CustomFieldDefinition['defaultValue'];
  const mergedDefault =
    dto.defaultValue !== undefined
      ? dto.defaultValue
      : adaptDefaultForMultiple(freshDefault, wasMultiple, nextMultiple);

  const txShape = checkDefinitionShape(nextType, mergedSettings, mergedDefault);
  if (txShape.length > 0) {
    throw new DomainException(ErrorCode.VALIDATION_FAILED, 'Invalid custom field shape', {
      issues: txShape,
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
