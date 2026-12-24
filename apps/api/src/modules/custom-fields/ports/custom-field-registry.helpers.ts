import {
  CUSTOM_FIELD_LIMITS,
  ErrorCode,
  isDashOnlyMarker,
  type CustomFieldDefinition,
  type CustomFieldValues,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { DefinitionMapper } from '../definitions/definition.mapper.js';
import type { DefinitionsRepository } from '../definitions/definitions.repository.js';
import type { CustomFieldIssue } from '../values/value-validator.js';
import type { PlaceTarget } from './custom-field-registry.port.js';

/** Дефисы-заглушки («-», «—») приводим к `null`. */
export function dashToNull<T>(value: T): T | null {
  return isDashOnlyMarker(value) ? null : value;
}

/** Значения существующих, но непривязанных к месту атрибутов → `not_in_type` (Р8, Р3). */
export function unboundIssues(
  all: readonly CustomFieldDefinition[],
  bound: readonly CustomFieldDefinition[],
  values: Readonly<Record<string, unknown>>,
): CustomFieldIssue[] {
  const boundIds = new Set(bound.map((definition) => definition.id));
  const knownIds = new Set(all.map((definition) => definition.id));
  return Object.entries(values)
    .filter(
      ([fieldId, value]) =>
        value !== null && value !== undefined && knownIds.has(fieldId) && !boundIds.has(fieldId),
    )
    .map(([fieldId]) => ({
      fieldId,
      reason: 'not_in_type' as const,
      message: 'Field is not bound to this place',
    }));
}

/** Пустой ввод при отсутствии определений — это «чужой ключ». */
export function assertNoInput(input: CustomFieldValues): void {
  const keys = Object.keys(input);
  if (keys.length === 0) return;
  throw invalidValues(
    keys.map((fieldId) => ({
      fieldId,
      reason: 'unknown' as const,
      message: 'Unknown custom field',
    })),
  );
}

/** Значения без полей, отвергнутых валидатором (умолчания).
 *  Общая ошибка батча (`fieldId === ''`) fail-closed отбрасывает весь батч. */
export function dropIssues(
  values: CustomFieldValues,
  issues: readonly CustomFieldIssue[],
): CustomFieldValues {
  if (issues.length === 0) return values;
  if (issues.some((issue) => issue.fieldId === '')) return {};
  const rejected = new Set(issues.map((issue) => issue.fieldId));
  return Object.fromEntries(Object.entries(values).filter(([fieldId]) => !rejected.has(fieldId)));
}

/** 422 с перечнем полей (Р2): `details.issues[] = {fieldId, reason, message}`. */
export function invalidValues(issues: readonly CustomFieldIssue[]): DomainException {
  return new DomainException(
    ErrorCode.CUSTOM_FIELD_VALUE_INVALID,
    'Custom field value is invalid',
    { issues },
  );
}

/** Стабильная строка значения: ключи объектов сортируются. */
export function canonical(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item)).join(',')}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Создаёт (или привязывает существующий типа `user`) атрибут для роли типа проекта (#38 п.13).
 * Вызывается внутри транзакции под `lockRegistry(tx)`.
 */
export async function createOrBindUserField(
  repository: DefinitionsRepository,
  mapper: DefinitionMapper,
  args: { name: string; target: PlaceTarget; actorId: string },
  tx: TransactionClient,
): Promise<CustomFieldDefinition> {
  const existing = await repository.findByName(args.name, null, tx);
  if (existing) {
    const full = await repository.findById(existing.id, tx);
    if (!full || full.type !== 'user' || full.isCompany) {
      throw DomainException.conflict(
        'Custom field with this name already exists with another type',
        { fieldId: existing.id, name: existing.name },
      );
    }
    await repository.ensureBindings(args.target.kind, args.target.id, [full.id], tx);
    const reloaded = (await repository.findById(full.id, tx)) ?? full;
    return mapper.toDto(reloaded, tx);
  }
  if ((await repository.countAll(tx)) >= CUSTOM_FIELD_LIMITS.portal) {
    throw new DomainException(ErrorCode.CUSTOM_FIELD_LIMIT_REACHED, 'Custom field limit reached', {
      limit: CUSTOM_FIELD_LIMITS.portal,
    });
  }
  const [number, maxOrder] = await Promise.all([
    repository.nextNumber(tx),
    repository.maxSortOrder(tx),
  ]);
  const created = await repository.create(
    {
      number,
      type: 'user',
      name: args.name,
      hint: null,
      settings: {},
      defaultValue: null,
      reportIndexed: false,
      isCompany: false,
      employeeCard: false,
      requiredOnInvite: false,
      sortOrder: maxOrder + 1,
      createdById: args.actorId,
    },
    tx,
  );
  await repository.ensureBindings(args.target.kind, args.target.id, [created.id], tx);
  const reloaded = (await repository.findById(created.id, tx)) ?? created;
  return mapper.toDto(reloaded, tx);
}
