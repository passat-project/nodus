import { Inject, Injectable } from '@nestjs/common';
import type { FormulaHostKind, FormulaNode, FormulaResponse } from '@nodus/contracts';
import { ErrorCode, isMultipleCustomField } from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import { DomainException } from '../../../core/errors/domain-exception.js';
import type { ProjectActor } from '../../projects/ports/project-reader.port.js';
import type {
  BindingFormulaTarget,
  BindingTargetsChangeQuery,
  BindingValuesComputation,
  FormulaCellRef,
  FormulaCells,
  FormulaComputation,
  FormulaPreviewEntry,
  FormulaPreviewOverride,
  FormulaRecalcOutcome,
  FormulaSaveArgs,
  FormulaStateMap,
} from '../ports/formula-cells.port.js';
import { FORMULA_ENGINE, type FormulaEngine } from '../ports/formula-engine.port.js';
import {
  computeBindingValues,
  findBindingTargetsForChange,
} from './formula-binding-materialize.js';
import { FormulaCellsRepository } from './formula-cells.repository.js';
import { formulaPlaceRejection } from './formula-cells.policy.js';
import { recalcCell } from './formula-cells.recalc.js';
import { asCellError, errorCodeOf, refOf } from './formula-cells.support.js';
import { computeFormula } from './formula-compute.js';
import {
  evaluateFormula,
  evaluateFormulaBatch,
  type FormulaBatchEvaluateOptions,
  type FormulaEvaluateOptions,
} from './formula-evaluate.js';
import { previewCells } from './formula-preview.js';
import { applyTypeFormulas } from './formula-type-formulas.js';
import { createFormulaCache, FormulaContextService } from './formula-context.service.js';
import { FormulaMetaService, type FormulaRegistrySnapshot } from './formula-meta.service.js';
import { FormulaValuesService } from './formula-values.service.js';

/**
 * Ячейки-формулы (#632, Р1/Р4/Р5): хранение, проверка, вычисление,
 * пересчёт. Значение результата НЕ пишется здесь — его материализует
 * штатный writer владельца хоста (I3, Р4); сервис отдаёт значение и ошибку.
 *
 * Ошибка ячейки не блокирует работу (Р13): сохраняется в formula_cells.error,
 * значение при ошибке пустое (протухшее число не показывается живым).
 */
@Injectable()
export class FormulaCellsService implements FormulaCells {
  constructor(
    private readonly repo: FormulaCellsRepository,
    private readonly meta: FormulaMetaService,
    private readonly context: FormulaContextService,
    private readonly values: FormulaValuesService,
    @Inject(FORMULA_ENGINE) private readonly engine: FormulaEngine,
  ) {}

  async stateFor(
    hostKind: FormulaHostKind,
    hostIds: readonly string[],
    tx?: TransactionClient,
    places?: ReadonlyMap<string, string | null>,
    actor?: ProjectActor,
  ): Promise<FormulaStateMap> {
    const result: FormulaStateMap = new Map();
    if (hostIds.length === 0) return result;
    const cells = await this.repo.listByHosts(hostKind, hostIds, tx);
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
    const snapshot = await this.meta.snapshot(tx);
    const cache = createFormulaCache();
    await applyTypeFormulas({
      hostKind,
      hostIds,
      places,
      actor,
      snapshot,
      ownByHost,
      result,
      tx,
      cache,
      context: this.context,
      engine: this.engine,
      values: this.values,
    });
    return result;
  }

  async read(
    hostKind: FormulaHostKind,
    hostId: string,
    fieldId: string,
    tx?: TransactionClient,
  ): Promise<FormulaResponse> {
    const cell = await this.repo.find(hostKind, hostId, fieldId, tx);
    if (cell) return { ast: cell.ast as FormulaNode, origin: 'own' };
    const snapshot = await this.meta.snapshot(tx);
    const host = await this.context.build({ hostKind, hostId, asts: [], snapshot }, tx);
    if (!host) throw DomainException.notFound('Formula host not found');
    const formula = host.placeFormula(fieldId);
    if (!formula) return { ast: null, origin: null };
    return { ast: formula, origin: 'type' };
  }

  async save(tx: TransactionClient, args: FormulaSaveArgs): Promise<FormulaComputation> {
    const snapshot = await this.meta.snapshot(tx);
    const definition = snapshot.byId.get(args.fieldId);
    if (!definition) throw DomainException.notFound('Custom field not found');
    this.assertValid(args.ast, args.hostKind, snapshot, definition);

    const context = await this.context.build(
      { hostKind: args.hostKind, hostId: args.hostId, asts: [args.ast], snapshot },
      tx,
    );
    if (!context) throw DomainException.notFound('Formula host not found');
    // Ядовитая ячейка: атрибут, которому некуда записать значение, не должен
    // получать формулу (иначе ошибка writer'а проглатывается и ячейка вечно
    // «здорова», а значение заморожено). Правило fail-open — см. policy.
    const rejection = formulaPlaceRejection(definition, context.host.placeId);
    if (rejection) {
      throw new DomainException(
        ErrorCode.FORMULA_SOURCE_FORBIDDEN,
        'Formula is invalid',
        { issues: [{ code: 'source_forbidden', path: '', message: rejection.message }] },
        422,
      );
    }
    const outcome = await computeFormula({
      ast: args.ast,
      context,
      snapshot,
      fieldId: definition.id,
      engine: this.engine,
      values: this.values,
    });
    const cellId = await this.repo.upsert(tx, {
      hostKind: args.hostKind,
      hostId: args.hostId,
      fieldId: args.fieldId,
      ast: args.ast as never,
      createdById: args.actorId,
    });
    await this.repo.replaceDeps(tx, cellId, context.depKeys);
    await this.repo.updateState(tx, cellId, { error: outcome.error, depth: 0 });
    return outcome;
  }

  async remove(
    tx: TransactionClient,
    args: { hostKind: FormulaHostKind; hostId: string; fieldId: string },
  ): Promise<void> {
    await this.repo.remove(tx, args.hostKind, args.hostId, args.fieldId);
  }

  async lockedFieldIds(
    tx: TransactionClient,
    hostKind: FormulaHostKind,
    hostId: string,
    fieldIds: readonly string[],
  ): Promise<Set<string>> {
    const result = new Set<string>();
    if (fieldIds.length === 0) return result;
    const own = new Set(
      (await this.repo.listByHost(hostKind, hostId, tx)).map((cell) => cell.fieldId),
    );
    const snapshot = await this.meta.snapshot(tx);
    // Место хоста нужно только когда на портале есть формулы привязок.
    let placeId: string | null = null;
    if (snapshot.bindingFormulas.size > 0) {
      const host = await this.context.record(
        hostKind,
        hostId,
        undefined,
        tx,
        createFormulaCache(),
        true,
      );
      placeId = host?.placeId ?? null;
    }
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

  dependentCellsByValues(
    hostKind: FormulaHostKind,
    hostId: string,
    numbers: readonly number[],
    tx?: TransactionClient,
  ): Promise<FormulaCellRef[]> {
    const keys = numbers.map((number) => `v:${hostKind}:${hostId}:${number}`);
    return this.repo.byDepKeys(keys, tx);
  }

  dependentCellsByAttrNumber(number: number, tx?: TransactionClient): Promise<FormulaCellRef[]> {
    return this.repo.byAttrNumber(number, tx);
  }

  dependentCellsByDepKey(key: string, tx?: TransactionClient): Promise<FormulaCellRef[]> {
    return this.repo.byDepKeys([key], tx);
  }

  dependentCellsByDepPrefix(prefix: string, tx?: TransactionClient): Promise<FormulaCellRef[]> {
    return this.repo.byDepPrefix(prefix, tx);
  }

  dependentCellsByField(fieldId: string, tx?: TransactionClient): Promise<FormulaCellRef[]> {
    return this.repo.byFieldId(fieldId, tx);
  }

  async cellsForHost(
    hostKind: FormulaHostKind,
    hostId: string,
    tx?: TransactionClient,
  ): Promise<FormulaCellRef[]> {
    const rows = await this.repo.listByHost(hostKind, hostId, tx);
    return rows.map((row) => refOf(row));
  }

  numberByDefinitionId(definitionId: string, tx?: TransactionClient): Promise<number | null> {
    return this.repo.findNumberById(definitionId, tx);
  }

  async depthOf(
    hostKind: FormulaHostKind,
    hostId: string,
    fieldId: string,
    tx?: TransactionClient,
  ): Promise<number | null> {
    const cell = await this.repo.find(hostKind, hostId, fieldId, tx);
    return cell?.recalcDepth ?? null;
  }

  /** Собирает общий набор зависимостей для чистых хелперов формул (I5). */
  private formulaDeps() {
    return {
      repo: this.repo,
      meta: this.meta,
      context: this.context,
      values: this.values,
      engine: this.engine,
    };
  }

  async recalc(
    tx: TransactionClient,
    ref: FormulaCellRef,
    depth: number,
  ): Promise<FormulaRecalcOutcome> {
    return recalcCell(this.formulaDeps(), tx, ref, depth);
  }

  /** Вычисление без записи (префилл окна/создания, Р12): ошибка расчёта — пустое значение. */
  async evaluate(
    hostKind: FormulaHostKind,
    hostId: string,
    ast: FormulaNode,
    opts: FormulaEvaluateOptions = {},
  ): Promise<FormulaComputation> {
    return evaluateFormula(this.formulaDeps(), hostKind, hostId, ast, opts);
  }

  /** Пакетное вычисление формул на одном общем контексте (ветки старта маршрута, #1808 Р4). */
  async evaluateBatch(
    hostKind: FormulaHostKind,
    hostId: string,
    asts: readonly FormulaNode[],
    opts: FormulaBatchEvaluateOptions = {},
  ): Promise<FormulaComputation[]> {
    return evaluateFormulaBatch(this.formulaDeps(), hostKind, hostId, asts, opts);
  }

  async cleanupHost(
    tx: TransactionClient,
    hostKind: FormulaHostKind,
    hostId: string,
  ): Promise<void> {
    await this.repo.deleteByHost(tx, hostKind, hostId);
  }

  /** Вычисление изменившихся значений формул привязки хоста для материализации в JSONB (BIZ-08). */
  computeBindingValues(
    tx: TransactionClient,
    hostKind: FormulaHostKind,
    hostId: string,
    opts?: { placeId?: string | null },
  ): Promise<BindingValuesComputation> {
    return computeBindingValues(this.formulaDeps(), tx, hostKind, hostId, opts);
  }

  /** Поиск целей привязки, чьи формулы привязки затронуты событием (BIZ-08). */
  bindingTargetsForChange(
    query: BindingTargetsChangeQuery,
    tx?: TransactionClient,
  ): Promise<BindingFormulaTarget[]> {
    return findBindingTargetsForChange({ meta: this.meta, engine: this.engine }, query, tx);
  }

  async preview(
    hostKind: FormulaHostKind,
    hostIds: readonly string[],
    override: FormulaPreviewOverride,
    tx?: TransactionClient,
  ): Promise<FormulaPreviewEntry[]> {
    return previewCells(this.formulaDeps(), hostKind, hostIds, override, tx);
  }

  /** Статическая проверка перед записью: блокирующие проблемы — 422 (Р13). */
  private assertValid(
    ast: FormulaNode,
    hostKind: FormulaHostKind,
    snapshot: FormulaRegistrySnapshot,
    definition: { type: string; settings?: unknown },
  ): void {
    const multiple = isMultipleCustomField(
      definition as { type: string; settings?: { multiple?: boolean } },
    );
    const validation = this.engine.validate(ast, {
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
}
