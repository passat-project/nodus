import {
  CUSTOM_FIELD_LIMITS,
  normalizeCustomFieldValue,
  type CustomFieldDefinition,
  type CustomFieldValue,
  type CustomFieldValues,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import { extractScalarIds } from '../values/reference-check.js';
import type {
  CustomFieldValueValidator,
  ValidateValuesOptions,
} from '../values/value-validator.js';
import { canonical, dashToNull } from './custom-field-registry.helpers.js';
import type { PrepareUpdateArgs, RegistryFieldChange } from './custom-field-registry.port.js';

/**
 * Валидирует кандидаты статических умолчаний чанками по `CUSTOM_FIELD_LIMITS.changes` (50):
 * при >50 умолчаниях на типе каждая ссылка проверяется без ложного отброса батча.
 */
export async function validateDefaultCandidatesChunked(
  validator: CustomFieldValueValidator,
  definitions: readonly CustomFieldDefinition[],
  all: readonly CustomFieldDefinition[],
  candidates: CustomFieldValues,
  tx: TransactionClient | undefined,
  actor: ProjectActor,
) {
  const entries = Object.entries(candidates);
  if (entries.length === 0) return [];
  const defById = new Map(definitions.map((d) => [d.id, d]));
  const issues = [];
  for (let offset = 0; offset < entries.length; offset += CUSTOM_FIELD_LIMITS.changes) {
    const chunkEntries = entries.slice(offset, offset + CUSTOM_FIELD_LIMITS.changes);
    const chunk = Object.fromEntries(chunkEntries) as CustomFieldValues;
    const chunkNeedsFilter = chunkEntries.some(([fieldId]) => {
      const def = defById.get(fieldId);
      return Boolean(def?.settings.filterTree && def.settings.filterTree.items.length > 0);
    });
    const chunkIssues = chunkNeedsFilter
      ? await validator.validate(definitions, chunk, tx, actor, { allDefinitions: all })
      : await validator.validate(definitions, chunk, tx);
    issues.push(...chunkIssues);
  }
  return issues;
}

/** Нормализует патч (дефисы → null, `.trim()` по определению) и собирает реально изменившиеся значения. */
export function normalizeUpdatePatch(
  all: readonly CustomFieldDefinition[],
  current: CustomFieldValues,
  rawPatch: Record<string, CustomFieldValue | null>,
): { patch: Record<string, CustomFieldValue | null>; changed: CustomFieldValues } {
  const allById = new Map(all.map((definition) => [definition.id, definition]));
  const patch = Object.fromEntries(
    Object.entries(rawPatch).map(([fieldId, rawValue]) => {
      const value = dashToNull(rawValue);
      if (value === null) return [fieldId, null] as const;
      const definition = allById.get(fieldId);
      return [fieldId, definition ? normalizeCustomFieldValue(definition, value) : value] as const;
    }),
  ) as Record<string, CustomFieldValue | null>;
  const changed: CustomFieldValues = {};
  for (const [fieldId, value] of Object.entries(patch)) {
    if (value === null) continue;
    if (canonical(current[fieldId]) !== canonical(value)) changed[fieldId] = value;
  }
  return { patch, changed };
}

/** Собирает опции валидатора для `prepareUpdate` (сохраняемые существующие ссылки и `filterTree`). */
export function buildUpdateValidateOpts(
  args: PrepareUpdateArgs,
  all: readonly CustomFieldDefinition[],
  definitions: readonly CustomFieldDefinition[],
  changed: CustomFieldValues,
): ValidateValuesOptions | undefined {
  const preservedIdsByField = new Map<string, ReadonlySet<string>>();
  for (const fieldId of Object.keys(changed)) {
    const existing = extractScalarIds(args.current[fieldId]);
    if (existing.length > 0) preservedIdsByField.set(fieldId, new Set(existing));
  }
  const needsFilterDefs = Object.keys(changed).some((fieldId) => {
    const def = definitions.find((d) => d.id === fieldId);
    return Boolean(def?.settings.filterTree && def.settings.filterTree.items.length > 0);
  });
  const hasOpts = Boolean(
    args.trusted || args.trustedFieldIds || preservedIdsByField.size > 0 || needsFilterDefs,
  );
  if (!hasOpts) return undefined;
  return {
    ...(args.trusted ? { trusted: true } : {}),
    ...(args.trustedFieldIds ? { trustedFieldIds: args.trustedFieldIds } : {}),
    ...(preservedIdsByField.size > 0 ? { preservedIdsByField } : {}),
    ...(needsFilterDefs ? { allDefinitions: all } : {}),
  };
}

/** Применяет нормализованный патч поверх `current` и формирует дифф `changes`. */
export function applyUpdatePatch(
  current: CustomFieldValues,
  patch: Record<string, CustomFieldValue | null>,
): { next: CustomFieldValues; changes: RegistryFieldChange[] } {
  const next: CustomFieldValues = { ...current };
  const changes: RegistryFieldChange[] = [];
  for (const [fieldId, value] of Object.entries(patch)) {
    const before = (current[fieldId] ?? null) as CustomFieldValue | null;
    if (value === null) {
      if (before === null) continue;
      delete next[fieldId];
      changes.push({ fieldId, from: before, to: null });
      continue;
    }
    if (canonical(before) === canonical(value)) continue;
    next[fieldId] = value;
    changes.push({ fieldId, from: before, to: value });
  }
  return { next, changes };
}
