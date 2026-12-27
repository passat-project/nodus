import type {
  CustomFieldType,
  CustomFieldValue,
  FormulaHostKind,
  FormulaNode,
} from '@nodus/contracts';
import { FORMULA_LIMITS } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import { NIL_SYNTHETIC_HOST_ID } from '../../../core/workflows/start-branch-select.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import type { FormulaComputation } from '../ports/formula-cells.port.js';
import type { FormulaEngine } from '../ports/formula-engine.port.js';
import type { FormulaRecordData } from '../ports/record-values.port.js';
import { isEmptyMaterializedResult } from './formula-compute.js';
import { isSlotOverflowed } from './formula-context.helpers.js';
import {
  createFormulaCache,
  type FormulaContextCache,
  type FormulaContextService,
} from './formula-context.service.js';
import type { FormulaMetaService } from './formula-meta.service.js';
import type { FormulaValuesService } from './formula-values.service.js';

/** Зависимости вычисления без записи (префилл окна/создания, Р12). */
export interface FormulaEvaluateDeps {
  meta: FormulaMetaService;
  context: FormulaContextService;
  values: FormulaValuesService;
  engine: FormulaEngine;
}

/** Параметры места для синтетического хоста ещё не созданной записи (#1808 Р7/Р11). */
export interface FormulaCreationPlace {
  projectId?: string | null;
  nodeId?: string | null;
  parentId?: string | null;
}

/** Параметры вычисления: `actor` — видимость хоста (Р7), `trustHost` — доверенный
 *  системный хост (правила автоматизации/`for_each` без утечки внешних источников),
 *  `fieldId`/`fieldType` — материализация результата под тип слота, `hostData` — снимок хоста
 *  (например, удалённой строки реестра в `registry_row_deleted`, #636). */
export interface FormulaEvaluateOptions {
  actor?: ProjectActor;
  trustHost?: boolean;
  fieldId?: string;
  fieldType?: CustomFieldType;
  tx?: TransactionClient;
  hostData?: FormulaRecordData;
}

/** Параметры пакетного вычисления формул на общем контексте (#1808 Р4). */
export interface FormulaBatchEvaluateOptions extends Omit<
  FormulaEvaluateOptions,
  'fieldId' | 'fieldType'
> {
  creation?: FormulaCreationPlace;
}

/** Системные поля синтетического хоста создания по виду сущности (#1808 Р11). */
function creationSystemFor(hostKind: FormulaHostKind, actorId?: string): Record<string, string> {
  if (!actorId) return {};
  switch (hostKind) {
    case 'task':
      return { creator: actorId, assignee: actorId };
    case 'project':
      return { manager: actorId };
    case 'letter':
      return { executor: actorId };
    case 'registry_row':
      return { createdBy: actorId };
    case 'node':
      return {};
  }
}

/**
 * Собирает синтетический хост ещё не созданной записи с наследованием места
 * (`nodeId`/`parentId` → `effectiveProjectId`) и fail-closed проверкой видимости
 * актёру (404 без оракула, #632 Р12 + #1808 Р7/Р11). Единая точка для
 * `FormulaApiService.creationContext` и `FORMULA_CELLS.evaluateBatch`.
 */
export async function buildCreationHostData(
  context: Pick<FormulaContextService, 'record'>,
  hostKind: FormulaHostKind,
  creation: FormulaCreationPlace,
  opts: {
    actor?: ProjectActor;
    trustHost?: boolean;
    tx?: TransactionClient;
    cache?: FormulaContextCache;
  } = {},
): Promise<FormulaRecordData> {
  const cache = opts.cache ?? createFormulaCache();
  const visibilityActor = opts.trustHost ? undefined : opts.actor;
  const requestedProjectId = creation.projectId ?? null;
  let nodeProjectId: string | null = null;
  if (creation.nodeId) {
    const node = await context.record('node', creation.nodeId, undefined, opts.tx, cache);
    if (!node) throw DomainException.notFound('Formula host not found');
    nodeProjectId = node.projectId;
    if (requestedProjectId !== null && node.projectId !== requestedProjectId) {
      throw DomainException.notFound('Formula host not found');
    }
  }
  let parent: FormulaRecordData | null = null;
  if (creation.parentId) {
    parent = await context.record('task', creation.parentId, visibilityActor, opts.tx, cache);
    if (!parent) throw DomainException.notFound('Formula host not found');
  }
  const effectiveProjectId = requestedProjectId ?? nodeProjectId ?? parent?.projectId ?? null;
  if (effectiveProjectId) {
    const project = await context.record(
      'project',
      effectiveProjectId,
      visibilityActor,
      opts.tx,
      cache,
    );
    if (!project) throw DomainException.notFound('Formula host not found');
  }
  if (parent && effectiveProjectId !== null && parent.projectId !== effectiveProjectId) {
    throw DomainException.notFound('Formula host not found');
  }
  return {
    kind: hostKind,
    id: NIL_SYNTHETIC_HOST_ID,
    values: {},
    system: creationSystemFor(hostKind, opts.actor?.id),
    projectId: effectiveProjectId,
    parentId: creation.parentId ?? null,
    nodeId: creation.nodeId ?? parent?.nodeId ?? null,
    placeId: null,
    confidential: false,
  };
}

/**
 * Вычисление без записи (префилл окна/создания, Р12): контекст хоста,
 * материализация под тип слота. Ошибка расчёта — пустое значение (Р13).
 */
export async function evaluateFormula(
  deps: FormulaEvaluateDeps,
  hostKind: FormulaHostKind,
  hostId: string,
  ast: FormulaNode,
  opts: FormulaEvaluateOptions = {},
): Promise<FormulaComputation> {
  const snapshot = await deps.meta.snapshot(opts.tx);
  const context = await deps.context.build(
    {
      hostKind,
      hostId,
      asts: [ast],
      snapshot,
      ...(opts.actor ? { actor: opts.actor } : {}),
      ...(opts.trustHost ? { trustHost: true } : {}),
      ...(opts.hostData ? { hostData: opts.hostData } : {}),
    },
    opts.tx,
  );
  if (!context) throw DomainException.notFound('Formula host not found');
  if (context.overflowed) {
    return {
      value: null,
      error: {
        code: 'selection_limit',
        message: `aggregate selection exceeds ${FORMULA_LIMITS.selection} records`,
      },
    };
  }
  const evaluation = deps.engine.evaluate(ast, context.resolver);
  if (evaluation.error) return { value: null, error: evaluation.error };
  const definition = opts.fieldId ? snapshot.byId.get(opts.fieldId) : undefined;
  const type = (definition?.type as CustomFieldType | undefined) ?? opts.fieldType;
  if (!type) {
    return { value: (evaluation.value ?? null) as CustomFieldValue | null, error: null };
  }
  // Грамматически пустой результат (`false` в `bool`, пустая/пробельная строка
  // в `text`/`long_text`/`link`) материализуется в `null` без `type_mismatch` (#1919).
  if (isEmptyMaterializedResult(type, evaluation.value)) {
    return { value: null, error: null };
  }
  const materialized = await deps.values.materialize(
    { type, settings: (definition?.settings ?? {}) as never },
    evaluation.value,
    opts.tx,
  );
  if (materialized === null && evaluation.value !== null) {
    return {
      value: null,
      error: { code: 'type_mismatch', message: `formula result does not fit ${type}` },
    };
  }
  return { value: materialized, error: null };
}

/**
 * Пакетное вычисление нескольких формул на одном общем контексте (#1808 Р4):
 * строит `FormulaContext` один раз на все `asts` (1 батч профилей/ролей);
 * `overflowed` проверяется отдельно для каждого слота (`isSlotOverflowed`).
 */
export async function evaluateFormulaBatch(
  deps: FormulaEvaluateDeps,
  hostKind: FormulaHostKind,
  hostId: string,
  asts: readonly FormulaNode[],
  opts: FormulaBatchEvaluateOptions = {},
): Promise<FormulaComputation[]> {
  if (asts.length === 0 && !opts.creation) return [];
  const cache = createFormulaCache();
  const hostData = opts.creation
    ? await buildCreationHostData(deps.context, hostKind, opts.creation, {
        actor: opts.actor,
        trustHost: opts.trustHost,
        tx: opts.tx,
        cache,
      })
    : opts.hostData;
  if (asts.length === 0) return [];
  const snapshot = await deps.meta.snapshot(opts.tx);
  const context = await deps.context.build(
    {
      hostKind,
      hostId: hostData?.id ?? hostId,
      asts,
      snapshot,
      ...(opts.actor ? { actor: opts.actor } : {}),
      ...(opts.trustHost ? { trustHost: true } : {}),
      ...(hostData ? { hostData } : {}),
    },
    opts.tx,
    cache,
  );
  if (!context) throw DomainException.notFound('Formula host not found');
  const overflowedSources = context.overflowedSources ?? new Set<string>();
  return asts.map((ast) => {
    if (context.overflowed && isSlotOverflowed(deps.engine.extractDeps(ast), overflowedSources)) {
      return {
        value: null,
        error: {
          code: 'selection_limit',
          message: `aggregate selection exceeds ${FORMULA_LIMITS.selection} records`,
        },
      };
    }
    const evaluation = deps.engine.evaluate(ast, context.resolver);
    if (evaluation.error) return { value: null, error: evaluation.error };
    return { value: (evaluation.value ?? null) as CustomFieldValue | null, error: null };
  });
}
