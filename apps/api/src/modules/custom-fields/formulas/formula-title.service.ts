import { Inject, Injectable } from '@nestjs/common';
import type { CustomFieldType, CustomFieldValues } from '@nodus/contracts';
import { extractDeps, textOf } from '@nodus/formula-engine';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import {
  USER_PROFILE_READER,
  type UserProfileReader,
} from '../../../core/ports/user-profile.port.js';
import { FORMULA_ENGINE, type FormulaEngine } from '../ports/formula-engine.port.js';
import type { FormulaTitleArgs, FormulaTitleEvaluator } from '../ports/formula-title.port.js';
import type { FormulaRecordData } from '../ports/record-values.port.js';
import { CustomFieldRefsHydrator } from '../values/refs-hydrator.js';
import { FormulaContextService } from './formula-context.service.js';
import { FormulaMetaService } from './formula-meta.service.js';

/** Максимальная длина сгенерированного заголовка задачи (соответствует `createTaskBodySchema`). */
const TITLE_MAX_LENGTH = 200;

/** Карта «тип кастомного атрибута → вид ссылки в CustomFieldRefsHydrator». */
const REF_KIND_BY_FIELD_TYPE: Readonly<Partial<Record<CustomFieldType, string>>> = {
  user: 'user',
  department: 'department',
  project: 'project',
  counterparty: 'counterparty',
  task: 'task',
  letter: 'letter',
  node: 'node',
  // Ссылка на строку реестра подставляется в формулу названия по заголовку строки (BIZ-13).
  registry_row: 'registry_row',
};

/**
 * Серверное вычисление формулы названия при создании записи со скрытым полем
 * заголовка (`hideTitle: true`, #437). Изолировано в модуле custom-fields:
 * переиспользует FormulaContextService, FormulaEngine и CustomFieldRefsHydrator
 * с соблюдением видимости актёру (никаких утечек чужих/удалённых ссылок).
 */
@Injectable()
export class FormulaTitleService implements FormulaTitleEvaluator {
  constructor(
    @Inject(FORMULA_ENGINE) private readonly engine: FormulaEngine,
    private readonly meta: FormulaMetaService,
    private readonly context: FormulaContextService,
    private readonly hydrator: CustomFieldRefsHydrator,
    @Inject(USER_PROFILE_READER) private readonly users: UserProfileReader,
  ) {}

  async evaluateTitle(args: FormulaTitleArgs, tx?: TransactionClient): Promise<string | null> {
    const snapshot = await this.meta.snapshot(tx);
    // Номера ссылочных полей, используемых в `ref_field` ({Ссылка · Поле}, #1616):
    // для них в `hostData.values` нужно сохранить исходный UUID до `context.build`,
    // иначе `resolveRefSource` не сможет загрузить целевую запись.
    const keepUuidNumbers = new Set(
      extractDeps(args.ast)
        .map((dep) => dep.refField)
        .filter((num): num is number => typeof num === 'number'),
    );
    const readableHost = await this.withReadableRefs(
      args.hostData,
      snapshot,
      args.actor,
      keepUuidNumbers,
      tx,
    );
    const context = await this.context.build(
      {
        hostKind: args.hostKind,
        hostId: args.hostData.id,
        asts: [args.ast],
        snapshot,
        actor: args.actor,
        hostData: readableHost,
      },
      tx,
    );
    if (!context || context.overflowed) return null;
    const evaluation = this.engine.evaluate(args.ast, context.resolver);
    if (evaluation.error || evaluation.value === null || evaluation.value === undefined) {
      return null;
    }
    const text = (
      typeof evaluation.value === 'string' ? evaluation.value : textOf(evaluation.value)
    )
      .trim()
      .slice(0, TITLE_MAX_LENGTH);
    return text.length > 0 ? text : null;
  }

  /**
   * Подменяет UUID-ссылки в копии `hostData` человеческими именами (ФИО
   * постановщика/ответственного, название подразделения/проекта/справочника),
   * сохраняя `projectId`/`parentId`/`nodeId` для навигации по связанным записям.
   */
  private async withReadableRefs(
    hostData: FormulaRecordData,
    snapshot: Awaited<ReturnType<FormulaMetaService['snapshot']>>,
    actor: FormulaTitleArgs['actor'],
    keepUuidNumbers: ReadonlySet<number>,
    tx?: TransactionClient,
  ): Promise<FormulaRecordData> {
    const definitions = [...snapshot.byId.values()].map((row) => ({
      id: row.id,
      type: row.type as CustomFieldType,
    }));
    const systemUserIds = [hostData.system.creator, hostData.system.assignee].filter(
      (value): value is string => typeof value === 'string' && value.length > 0,
    );
    const [refs, userRefs] = await Promise.all([
      this.hydrator.hydrate(definitions, hostData.values, actor, tx),
      systemUserIds.length > 0 ? this.users.findRefs([...new Set(systemUserIds)], tx) : [],
    ]);
    const refNames = new Map<string, string>();
    for (const ref of refs) {
      if (ref.name) refNames.set(`${ref.kind}:${ref.id}`, ref.name);
    }
    const userNames = new Map(userRefs.map((user) => [user.id, user.displayName]));

    const nextSystem = { ...hostData.system };
    // Сохраняем исходные UUID `creator`/`assignee` в `systemRefs` до подмены на ФИО (#1808 Р4):
    // так в `titleFormula` одновременно работают `{Автор}` (ФИО) и `{Автор · Должность}` (`record_user`).
    const systemRefs: Record<string, string | null> = { ...(hostData.systemRefs ?? {}) };
    if (typeof nextSystem.creator === 'string') {
      systemRefs.creator = nextSystem.creator;
      nextSystem.creator = userNames.get(nextSystem.creator) ?? null;
    }
    if (typeof nextSystem.assignee === 'string') {
      systemRefs.assignee = nextSystem.assignee;
      nextSystem.assignee = userNames.get(nextSystem.assignee) ?? null;
    }

    const nextValues: Record<string, unknown> = { ...hostData.values };
    for (const [fieldId, raw] of Object.entries(hostData.values)) {
      const def = snapshot.byId.get(fieldId);
      if (!def || keepUuidNumbers.has(def.number)) continue;
      const kind = REF_KIND_BY_FIELD_TYPE[def.type as CustomFieldType];
      if (!kind) continue;
      if (Array.isArray(raw)) {
        const names = raw
          .map((id) => refNames.get(`${kind}:${String(id)}`))
          .filter((name): name is string => Boolean(name));
        if (names.length > 0) nextValues[fieldId] = names;
        else delete nextValues[fieldId];
      } else if (typeof raw === 'string') {
        const name = refNames.get(`${kind}:${raw}`);
        if (name) nextValues[fieldId] = name;
        else delete nextValues[fieldId];
      }
    }

    return {
      ...hostData,
      system: nextSystem,
      systemRefs,
      values: nextValues as CustomFieldValues,
    };
  }
}
