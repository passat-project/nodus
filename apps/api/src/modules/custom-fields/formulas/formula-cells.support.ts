import { ErrorCode, formulaRegistryIds, isMultipleCustomField } from '@nodus/contracts';
import type { FormulaCellError, FormulaHostKind, FormulaNode } from '@nodus/contracts';
import type { FormulaValidationIssue } from '@nodus/formula-engine';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import type { RegistryReader } from '../../registries/ports/registry-reader.port.js';
import type { FormulaCellRef, FormulaStateMap } from '../ports/formula-cells.port.js';
import type { FormulaEngine } from '../ports/formula-engine.port.js';
import type { FormulaCellRow } from './formula-cells.repository.js';
import type { FormulaRegistrySnapshot } from './formula-meta.service.js';

/** Вспомогательное для сервиса ячеек (#632): коды отказа, формы строк и сборка состояний. */

export function errorCodeOf(issue: FormulaValidationIssue): ErrorCode {
  switch (issue.code) {
    case 'type_mismatch':
      return ErrorCode.FORMULA_TYPE_MISMATCH;
    case 'source_forbidden':
    case 'selector_forbidden':
      return ErrorCode.FORMULA_SOURCE_FORBIDDEN;
    case 'depth':
    case 'nodes':
    case 'sources':
    case 'literal_text':
      return ErrorCode.FORMULA_LIMIT_EXCEEDED;
    default:
      return ErrorCode.FORMULA_AST_INVALID;
  }
}

export function refOf(row: FormulaCellRow): FormulaCellRef {
  return {
    cellId: row.id,
    hostKind: row.hostKind as FormulaHostKind,
    hostId: row.hostId,
    fieldId: row.fieldId,
  };
}

/** Ошибка ячейки из JSONB (терпимо к старым формам). */
export function asCellError(raw: unknown): FormulaCellError {
  const value = raw as Partial<FormulaCellError> | null;
  return {
    code: (value?.code ?? 'eval_failed') as FormulaCellError['code'],
    message: value?.message ?? 'formula evaluation failed',
    ...(typeof value?.number === 'number' ? { number: value.number } : {}),
  };
}

/** Ошибка ячейки или null: JSONB `DbNull` — ошибки нет (Р13). */
export function cellErrorOf(raw: unknown): FormulaCellError | null {
  return raw === null || raw === undefined ? null : asCellError(raw);
}

/** Собирает карту состояний собственных формул по списку строк ячеек хостов. */
export function collectOwnFormulaStates(cells: readonly FormulaCellRow[]): {
  result: FormulaStateMap;
  ownByHost: Map<string, string[]>;
} {
  const result: FormulaStateMap = new Map();
  const ownByHost = new Map<string, string[]>();
  for (const cell of cells) {
    const state = result.get(cell.hostId) ?? { values: {}, formulas: {} };
    state.formulas[cell.fieldId] = {
      origin: 'own',
      ...(cell.error ? { error: asCellError(cell.error) } : {}),
    };
    result.set(cell.hostId, state);
    const own = ownByHost.get(cell.hostId) ?? [];
    own.push(cell.fieldId);
    ownByHost.set(cell.hostId, own);
  }
  return { result, ownByHost };
}

/** Возвращает множество ID полей, заблокированных собственной формулой или формулой привязки места. */
export function collectLockedFieldIds(
  fieldIds: readonly string[],
  own: ReadonlySet<string>,
  snapshot: FormulaRegistrySnapshot,
  placeId: string | null,
): Set<string> {
  const result = new Set<string>();
  for (const fieldId of fieldIds) {
    if (own.has(fieldId)) {
      result.add(fieldId);
      continue;
    }
    if (!placeId) continue;
    if (
      (snapshot.bindingFormulas.get(placeId) ?? []).some((slot) => slot.definitionId === fieldId)
    ) {
      result.add(fieldId);
    }
  }
  return result;
}

/** Статическая проверка AST перед записью ячейки: блокирующие ошибки → 422 (Р13). */
export function assertFormulaAstValid(
  engine: FormulaEngine,
  ast: FormulaNode,
  hostKind: FormulaHostKind,
  snapshot: FormulaRegistrySnapshot,
  definition: { type: string; settings?: unknown },
): void {
  const multiple = isMultipleCustomField(
    definition as { type: string; settings?: { multiple?: boolean } },
  );
  const validation = engine.validate(ast, {
    hostKind,
    meta: snapshot.meta,
    targetFieldType: definition.type as never,
    ...(multiple ? { targetFieldMultiple: true } : {}),
  });
  const blocking = validation.issues.filter((issue) => issue.blocking);
  if (blocking.length === 0) return;
  throw new DomainException(
    errorCodeOf(blocking[0]!),
    'Formula is invalid',
    { issues: blocking },
    422,
  );
}

/**
 * Проверяет существование, неархивность и доступ автора ко всем реестрам,
 * упомянутым в `registry_lookup` формулы. Отклоняет недоступный/архивный
 * реестр единым 422 `FORMULA_SOURCE_FORBIDDEN` без раскрытия существования.
 */
export async function assertFormulaRegistriesAccessible(
  registries: RegistryReader | undefined,
  ast: FormulaNode,
  actor: ProjectActor | undefined,
  tx?: TransactionClient,
): Promise<void> {
  const registryIds = formulaRegistryIds(ast);
  if (registryIds.length === 0) return;
  if (!registries) {
    throw new DomainException(
      ErrorCode.FORMULA_SOURCE_FORBIDDEN,
      'Referenced registry is not accessible',
      { issues: [{ code: 'source_forbidden', path: '', message: 'Registry is not accessible' }] },
      422,
    );
  }
  for (const registryId of registryIds) {
    const active = await registries.existsActive(registryId, tx);
    if (!active) {
      throw new DomainException(
        ErrorCode.FORMULA_SOURCE_FORBIDDEN,
        'Referenced registry is not accessible',
        { issues: [{ code: 'source_forbidden', path: '', message: 'Registry is not accessible' }] },
        422,
      );
    }
    if (actor && !(await registries.canViewRegistry(registryId, actor, tx))) {
      throw new DomainException(
        ErrorCode.FORMULA_SOURCE_FORBIDDEN,
        'Referenced registry is not accessible',
        { issues: [{ code: 'source_forbidden', path: '', message: 'Registry is not accessible' }] },
        422,
      );
    }
  }
}
