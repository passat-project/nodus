import {
  ErrorCode,
  normalizeCustomFieldValue,
  type CustomFieldDefinition,
  type CustomFieldValue,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import { extractScalarIds } from '../values/reference-check.js';
import type { CustomFieldValueValidator } from '../values/value-validator.js';
import type { FieldDefinitionRow } from './definition.mapper.js';
import { loadAllDefinitionsMeta } from './definition-multiple-narrow.js';
import type { DefinitionsRepository } from './definitions.repository.js';

/**
 * Валидирует и нормализует новое значение глобальной переменной компании (`isCompany`)
 * строго против актуального снимка `fresh` внутри транзакции под `lockRegistry(tx)`.
 */
export async function validateAndNormalizeCompanyValueInTx(args: {
  id: string;
  fresh: FieldDefinitionRow;
  value: CustomFieldValue | null;
  actor: ProjectActor;
  tx: TransactionClient;
  definitions: DefinitionsRepository;
  validator: CustomFieldValueValidator;
}): Promise<CustomFieldValue | null> {
  const { id, fresh, value, actor, tx, definitions, validator } = args;
  if (!fresh.isCompany) {
    throw new DomainException(
      ErrorCode.CUSTOM_FIELD_VALUE_INVALID,
      'Field is not a company variable',
      {
        issues: [{ fieldId: id, reason: 'invalid', message: 'Field is not a company variable' }],
      },
    );
  }
  if (value === null) return null;

  const freshFacts = {
    id: fresh.id,
    type: fresh.type as CustomFieldDefinition['type'],
    settings: (fresh.settings ?? {}) as CustomFieldDefinition['settings'],
  };
  const existing = extractScalarIds(fresh.companyValue?.value as CustomFieldValue | null);
  const preservedIdsByField = existing.length > 0 ? new Map([[id, new Set(existing)]]) : undefined;
  const allDefinitions = freshFacts.settings.filterTree?.items.length
    ? await loadAllDefinitionsMeta(definitions, tx)
    : undefined;
  const issues =
    preservedIdsByField || allDefinitions
      ? await validator.validate([freshFacts], { [id]: value }, tx, actor, {
          ...(preservedIdsByField ? { preservedIdsByField } : {}),
          ...(allDefinitions ? { allDefinitions } : {}),
        })
      : await validator.validate([freshFacts], { [id]: value }, tx, actor);
  if (issues.length > 0) {
    throw new DomainException(ErrorCode.CUSTOM_FIELD_VALUE_INVALID, 'Value is invalid', {
      issues,
    });
  }
  return normalizeCustomFieldValue(freshFacts, value);
}
