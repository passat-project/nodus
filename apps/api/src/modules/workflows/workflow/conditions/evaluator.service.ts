import { Inject, Injectable, Optional } from '@nestjs/common';
import type {
  ConditionSubject,
  RecordSelection,
  TransitionBlockReason,
  WorkflowCondition,
  WorkflowValidator,
} from '@nodus/contracts';

import type { ProjectActor } from '../../../projects/ports/project-reader.port.js';
import {
  FIELD_BINDING_TARGET_READER,
  type FieldBindingTargetReader,
} from '../../../projects/ports/field-binding-targets.port.js';
import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import {
  CONDITION_RECORDS_READER,
  formulaHostFromSnapshot,
  type ConditionHost,
  type ConditionRecordData,
  type ConditionRecordsReader,
  type ConditionSelection,
} from '../../../custom-fields/ports/condition-records.port.js';
import {
  CUSTOM_FIELD_REGISTRY,
  type CustomFieldRegistry,
} from '../../../custom-fields/ports/custom-field-registry.port.js';
import {
  FORMULA_CELLS,
  type FormulaCells,
} from '../../../custom-fields/ports/formula-cells.port.js';
import { ProcessTypesRepository } from '../../types/process-types.repository.js';
import { WorkflowRepository } from '../workflow.repository.js';
import type { ConditionStageIndex, ConditionStageInfo } from './condition-logic.js';
import {
  evaluateSelection,
  overflowReason,
  predicatePasses,
  recordsReason,
} from './condition-logic.js';

/** Условия/проверки общей выборки и формулы (#635). */
export type ConditionRule =
  | Extract<WorkflowCondition, { kind: 'records' | 'formula' }>
  | Extract<WorkflowValidator, { kind: 'records' | 'formula' }>;

/**
 * Рантайм одного вызова движка: индекс стадий и определения атрибутов
 * читаются один раз на available/execute, повторные правила (одна и та же
 * проверка у нескольких кнопок) не пересчитываются.
 */
export interface ConditionRuntime {
  /** Условие «кто и когда видит кнопку» (#635): истинно ли. */
  conditionPasses(rule: ConditionRule): Promise<boolean>;
  /** Проверка-валидатор (#635): причина блокировки или null (пройдена). */
  validatorReason(rule: ConditionRule): Promise<TransitionBlockReason | null>;
  /** Записи выборки шага (#634): субъект + условия (И), без квантора.
   *  `overflowed` — выборка больше потолка #635, состав не полон. */
  matching(selection: RecordSelection): Promise<ConditionSelection>;
  /** Запись в итоговом статусе (закрыта) — шаги перевода её пропускают. */
  isClosed(record: ConditionRecordData): Promise<boolean>;
  /** Видимые актору записи — имена в причинах отказа шага. */
  visibleOf(records: readonly ConditionRecordData[]): Promise<ReadonlySet<string>>;
}

type ConditionGate = Extract<WorkflowValidator, { kind: 'records' | 'formula' }>;

/**
 * Единственный вход вычисления общей выборки (#635, unified-model §7 «Одна
 * выборка на всё»): условия кнопок (прячет), проверки (не пускает, причина),
 * завтра — шаги (#634), правила (#448), показатели папки (#865), фильтр
 * списков (#435). Множества записей читает порт CONDITION_RECORDS_READER
 * (полный состав — квантор честный; видимость актора фильтрует причину),
 * формулы — FORMULA_CELLS.evaluate; стадии с отметками «результат выдан» —
 * репозитории своего модуля.
 */
/** Общий кэш справочников на один батч карточек (#1431): снимает N+1 загрузки
 *  определений реестров и стадий в `computeAvailableBundleBatch`. */
export interface ConditionBatchCache {
  defs?: Map<string, Awaited<ReturnType<CustomFieldRegistry['definitions']>>[number]>;
  typeStages: Map<string, Map<string, ConditionStageInfo>>;
  projectWorkflowByType?: Map<string, string>;
}

/** Создаёт пустой батч-кэш для повторного использования между карточками одной страницы. */
export function createConditionBatchCache(): ConditionBatchCache {
  return { typeStages: new Map() };
}

@Injectable()
export class ConditionEvaluator {
  constructor(
    @Inject(CONDITION_RECORDS_READER) private readonly records: ConditionRecordsReader,
    @Inject(FORMULA_CELLS) private readonly cells: FormulaCells,
    @Inject(CUSTOM_FIELD_REGISTRY) private readonly registry: CustomFieldRegistry,
    private readonly types: ProcessTypesRepository,
    private readonly workflows: WorkflowRepository,
    @Optional()
    @Inject(FIELD_BINDING_TARGET_READER)
    private readonly bindingTargets?: FieldBindingTargetReader,
  ) {}

  async runtime(
    tx: TransactionClient,
    host: ConditionHost,
    actor: ProjectActor,
    opts?: { trustHost?: boolean; sharedCache?: ConditionBatchCache },
  ): Promise<ConditionRuntime> {
    const shared = opts?.sharedCache;
    let defs = shared?.defs;
    if (!defs) {
      defs = new Map(
        (await this.registry.definitions({}, tx)).map((definition) => [definition.id, definition]),
      );
      if (shared) shared.defs = defs;
    }
    const typeStages = shared?.typeStages ?? new Map<string, Map<string, ConditionStageInfo>>();
    const stageIndex: ConditionStageIndex = { stages: typeStages };
    const selectionCache = new Map<string, ConditionSelection>();
    const conditionCache = new Map<string, boolean>();
    const reasonCache = new Map<string, TransitionBlockReason | null>();

    const selectionOf = async (subject: ConditionSubject): Promise<ConditionSelection> => {
      const key = JSON.stringify(subject);
      const cached = selectionCache.get(key);
      if (cached !== undefined) return cached;
      const selection = await this.records.selection(host, subject, tx);
      selectionCache.set(key, selection);
      return selection;
    };

    let projectWorkflowByType: Map<string, string> | null = shared?.projectWorkflowByType ?? null;
    const ensureStages = async (typeIds: readonly string[]): Promise<void> => {
      for (const typeId of typeIds) {
        if (typeStages.has(typeId)) continue;
        // Ищем маршрут в типах процессов (`task`/`letter`), а при отсутствии —
        // в типах проектов (`project`, #856). Папки маршрута не имеют → пусто.
        let workflowId = await this.types.workflowIdOf(typeId).catch(() => null);
        if (!workflowId && this.bindingTargets) {
          if (projectWorkflowByType === null) {
            const pTypes = await this.bindingTargets.projectTypes().catch(() => []);
            const entries: [string, string][] = [];
            for (const pt of pTypes) {
              if (pt.workflowId) entries.push([pt.id, pt.workflowId]);
            }
            projectWorkflowByType = new Map(entries);
            if (shared) shared.projectWorkflowByType = projectWorkflowByType;
          }
          workflowId = projectWorkflowByType.get(typeId) ?? null;
        }
        const stages = workflowId ? await this.workflows.findStages(workflowId, tx) : [];
        typeStages.set(
          typeId,
          new Map(
            stages.map((stage) => [
              stage.id,
              {
                systemState: stage.systemState,
                outcome: stage.outcome,
                resultIssued: stage.resultIssued,
              },
            ]),
          ),
        );
      }
    };

    const typeIdsOf = (records: readonly ConditionRecordData[]): string[] => [
      ...new Set(records.map((record) => record.typeId).filter((id): id is string => id !== null)),
    ];

    const evaluateRecords = async (
      rule: Extract<ConditionRule, { kind: 'records' }>,
    ): Promise<{
      passed: boolean;
      violators: ConditionRecordData[];
      overflowed: boolean;
    }> => {
      const { records, overflowed } = await selectionOf(rule.query.subject);
      await ensureStages(typeIdsOf(records));
      // ConditionRecordData структурно покрывает ConditionRow логики.
      const result = evaluateSelection(
        records,
        rule.query.where,
        rule.query.quantifier,
        stageIndex,
        defs,
      );
      // Потолок выборки (#635): сверх потолка квантор не считается —
      // условие ложно, проверка непройдена (fail-closed).
      return { ...result, passed: result.passed && !overflowed, overflowed };
    };

    const evaluateFormula = async (
      ast: Extract<ConditionRule, { kind: 'formula' }>['formula'],
    ): Promise<boolean> => {
      const hostData = formulaHostFromSnapshot(host);
      const result = await this.cells.evaluate(host.kind, host.id, ast, {
        actor,
        tx,
        ...(opts?.trustHost ? { trustHost: true } : {}),
        ...(hostData ? { hostData } : {}),
      });
      return result.error === null && result.value === true;
    };

    const visibleOf = async (
      violators: readonly ConditionRecordData[],
    ): Promise<ReadonlySet<string>> => this.records.visibleOf(violators, actor, tx);

    return {
      async conditionPasses(rule: ConditionRule): Promise<boolean> {
        const key = JSON.stringify(rule);
        const cached = conditionCache.get(key);
        if (cached !== undefined) return cached;
        const passed =
          rule.kind === 'records'
            ? (await evaluateRecords(rule)).passed
            : await evaluateFormula(rule.formula);
        conditionCache.set(key, passed);
        return passed;
      },
      async validatorReason(rule: ConditionGate): Promise<TransitionBlockReason | null> {
        const key = JSON.stringify(rule);
        if (reasonCache.has(key)) return reasonCache.get(key)!;
        let reason: TransitionBlockReason | null = null;
        if (rule.kind === 'records') {
          const { passed, violators, overflowed } = await evaluateRecords(rule);
          if (overflowed) {
            reason = overflowReason(rule.title);
          } else if (!passed) {
            reason = recordsReason(rule.title, violators, await visibleOf(violators));
          }
        } else if (!(await evaluateFormula(rule.formula))) {
          reason = { kind: 'formula', title: rule.title };
        }
        reasonCache.set(key, reason);
        return reason;
      },
      async matching(selection: RecordSelection): Promise<ConditionSelection> {
        const { records, overflowed } = await selectionOf(selection.subject);
        await ensureStages(typeIdsOf(records));
        return {
          records: records.filter((record) =>
            selection.where.every((predicate) =>
              predicatePasses(record, predicate, stageIndex, defs),
            ),
          ),
          overflowed,
        };
      },
      async isClosed(record: ConditionRecordData): Promise<boolean> {
        await ensureStages(typeIdsOf([record]));
        return predicatePasses(record, { kind: 'system_state', state: 'closed' }, stageIndex, defs);
      },
      visibleOf,
    };
  }
}
