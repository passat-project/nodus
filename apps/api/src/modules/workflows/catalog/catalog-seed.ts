import {
  customFieldIdOfKey,
  folderActionDefSchema,
  folderIndicatorDefSchema,
  isCreationSlot,
  taskTemplateBodySchema,
  workflowRuleSchema,
  type CreationForm,
  type WorkflowRule,
} from '@nodus/contracts';

import type { TransactionClient } from '../../../core/database/transaction-runner.js';
import type { CustomFieldRegistry } from '../../custom-fields/ports/custom-field-registry.port.js';
import type { NodeKindCatalogSeeder } from '../../projects/ports/node-kind-catalog-seeder.port.js';
import { parseForm } from '../workflow/transition-form.js';
import { parseRules } from '../workflow/transition-rules.js';
import { catalogUuid } from './catalog-ids.js';
import { resolveCatalogRefs, type CatalogRefs } from './catalog-refs.js';
import type {
  CatalogActionData,
  CatalogRepository,
  CatalogStageData,
} from './catalog.repository.js';
import type {
  CatalogAction,
  CatalogFieldBinding,
  CatalogNodeKindDef,
  CatalogRule,
  CatalogTemplate,
} from './system-catalog.js';

/**
 * Засев содержимого системного каталога сверх стадий и кнопок (#463):
 * шаблоны задач типа (#436), действия без смены статуса (#633) и правила
 * процесса (#448). Всё — в транзакции бутстрапа, ссылки по кодам
 * (`@stage:`/`@transition:`/`@template:`/`@type:`) подменяются на id
 * рекурсивно, id правил и шаблонов детерминированы (`catalogUuid`).
 */

export interface CatalogSeedContext {
  tx: TransactionClient;
  repo: CatalogRepository;
  workflowId: string;
  /** Код своего маршрута: `@transition:<code>` без префикса — про него. */
  workflowCode: string;
  /** Код стадии → id (стадии маршрута уже засеяны). */
  stages: ReadonlyMap<string, string>;
  refs: CatalogRefs;
}

/** Шаблоны задач типа (#436): до маршрутов — шаги `create_tasks` ссылаются
 *  на них по коду. Ключ засева — детерминированный id от кодов типа и
 *  шаблона (колонки кода у `task_templates` нет). */
export async function seedTemplates(
  tx: TransactionClient,
  repo: CatalogRepository,
  def: { typeId: string; typeCode: string; templates: readonly CatalogTemplate[] },
): Promise<void> {
  for (const [index, tpl] of def.templates.entries()) {
    // `code` — ключ каталога, в тело шаблона не входит (схема отбросит лишнее).
    const body = taskTemplateBodySchema.parse(tpl);
    await repo.upsertTemplate(tx, {
      id: catalogUuid(def.typeCode, 'template', tpl.code),
      typeId: def.typeId,
      sortOrder: index,
      body,
    });
  }
}

/** Действия каталога (#633): создание/обновление по `code` и архив живых
 *  действий вне каталога — как у кнопок-переходов. Возвращает коды
 *  заархивированных (журнал бутстрапа). */
export async function seedActions(
  ctx: CatalogSeedContext,
  defs: readonly CatalogAction[],
): Promise<string[]> {
  const now = new Date();
  const catalogCodes = new Set(defs.map((a) => a.code));
  const archived: string[] = [];
  for (const live of await ctx.repo.liveActions(ctx.tx, ctx.workflowId)) {
    // Действия без кода ставит редактор (маршрут тогда уже настроен) — их не
    // трогаем, как и некодированные кнопки-переходы.
    if (live.code && !catalogCodes.has(live.code)) {
      await ctx.repo.archiveAction(ctx.tx, live.id, now);
      archived.push(live.code);
    }
  }
  for (const [index, action] of defs.entries()) {
    const data = await actionData(ctx, action, index);
    const found = await ctx.repo.findAction(ctx.tx, ctx.workflowId, action.code);
    if (found) await ctx.repo.updateAction(ctx.tx, found.id, data);
    else await ctx.repo.createAction(ctx.tx, ctx.workflowId, action.code, data);
  }
  return archived;
}

async function actionData(
  ctx: CatalogSeedContext,
  action: CatalogAction,
  index: number,
): Promise<CatalogActionData> {
  const raw = { ...(action.rules ?? {}), steps: action.steps ?? action.rules?.steps ?? [] };
  const rules = await resolveCatalogRefs(raw, ctx.refs);
  let stageId: string | null = null;
  if (action.stage !== null) {
    stageId = ctx.stages.get(action.stage) ?? null;
    if (!stageId) {
      throw new Error(
        `Системный каталог: действие «${action.code}» — стадия «${action.stage}» не найдена в маршруте ${ctx.workflowCode}`,
      );
    }
  }
  return {
    name: action.name,
    stageId,
    display: action.display,
    sortOrder: index,
    rules: parseRules(rules),
    form: parseForm(action.form ?? {}),
  };
}

/** Правила процесса (#448) — раздел документа маршрута: id правила —
 *  стабильный uuid v5 от кодов маршрута и правила (колонки кода у правила
 *  нет), владельца у системного правила нет. Раздел пишется целиком: правил
 *  вне каталога у некастомизированного маршрута не остаётся. */
export async function seedRules(
  ctx: CatalogSeedContext,
  defs: readonly CatalogRule[],
  fieldNumbers?: ReadonlyMap<string, number>,
): Promise<void> {
  const rules: WorkflowRule[] = [];
  for (const def of defs) {
    if (def.requiresFields?.some((id) => !fieldNumbers?.has(id))) continue;
    const event = await resolveCatalogRefs(def.event, ctx.refs);
    const conditions = await resolveCatalogRefs(def.conditions ?? [], ctx.refs);
    const steps = await resolveCatalogRefs(def.steps ?? [], ctx.refs);
    rules.push(
      workflowRuleSchema.parse({
        id: catalogUuid(ctx.workflowCode, 'rule', def.code),
        name: def.name,
        ownerId: null,
        event,
        conditions,
        steps,
        onAutomation: def.onAutomation ?? false,
        enabled: def.enabled ?? true,
      }),
    );
  }
  await ctx.repo.saveRules(ctx.tx, ctx.workflowId, rules);
}

/** Разрешает форму создания типа процесса из каталога: подставляет `@field_number:`
 *  в `titleFormula` и отбрасывает слоты отсутствующих в БД атрибутов (#557). */
export async function resolveTypeCreationForm(
  form: CreationForm | undefined,
  refs: CatalogRefs,
  fieldNumbers: ReadonlyMap<string, number>,
): Promise<CreationForm | undefined> {
  if (!form) return undefined;
  const fields = form.fields.filter((el) => {
    if (!isCreationSlot(el)) return true;
    const fid = customFieldIdOfKey(el.key);
    return fid === null || fieldNumbers.has(fid);
  });
  let titleFormula = form.titleFormula;
  if (titleFormula) {
    try {
      titleFormula = await resolveCatalogRefs(titleFormula, refs);
    } catch {
      titleFormula = null;
    }
  }
  return { ...form, fields, ...(titleFormula !== undefined ? { titleFormula } : {}) };
}

/** Идемпотентная допривязка системных атрибутов типа процесса (с формулами и счётчиками, #557). */
export async function seedTypeFieldBindings(
  tx: TransactionClient,
  customFields: CustomFieldRegistry | undefined,
  typeId: string,
  bindings: readonly CatalogFieldBinding[] | undefined,
  refs: CatalogRefs,
  fieldNumbers: ReadonlyMap<string, number>,
): Promise<void> {
  if (!customFields?.ensureBindingConfigs || !bindings?.length) return;
  const ready: { fieldId: string; numberOnCreate?: boolean; defaultFormula?: unknown }[] = [];
  for (const item of bindings) {
    if (!fieldNumbers.has(item.fieldId)) continue;
    let defaultFormula: unknown = undefined;
    if (
      item.defaultFormula !== undefined &&
      !item.requiresFields?.some((req) => !fieldNumbers.has(req))
    ) {
      defaultFormula = await resolveCatalogRefs(item.defaultFormula, refs);
    }
    ready.push({
      fieldId: item.fieldId,
      ...(item.numberOnCreate ? { numberOnCreate: true } : {}),
      ...(defaultFormula !== undefined ? { defaultFormula } : {}),
    });
  }
  if (ready.length > 0) {
    await customFields.ensureBindingConfigs({ kind: 'process_type', id: typeId }, ready, tx);
  }
}

/** «Засев один раз» системных видов папок (показатели, подпись, действия) через порт `projects` (#557). */
export async function seedCatalogNodeKinds(
  tx: TransactionClient,
  seeder: NodeKindCatalogSeeder | undefined,
  defs: readonly CatalogNodeKindDef[],
  refs: CatalogRefs,
): Promise<void> {
  if (!seeder || defs.length === 0) return;
  for (const def of defs) {
    const resolvedIndicators = def.indicators
      ? (await resolveCatalogRefs(def.indicators, refs)).map((item) =>
          folderIndicatorDefSchema.parse(item),
        )
      : undefined;
    const resolvedActions = def.actions
      ? (await resolveCatalogRefs(def.actions, refs)).map((item) =>
          folderActionDefSchema.parse(item),
        )
      : undefined;
    await seeder.seedCatalogKind(tx, {
      code: def.code,
      revision: def.revision,
      ...(def.form !== undefined ? { form: def.form } : {}),
      ...(def.titleFormula !== undefined ? { titleFormula: def.titleFormula } : {}),
      ...(resolvedIndicators !== undefined ? { indicators: resolvedIndicators } : {}),
      ...(resolvedActions !== undefined ? { actions: resolvedActions } : {}),
    });
  }
}

/** Поля системной стадии, разошедшиеся с каталогом (null — совпадает). */
export function stageDrift(
  found: CatalogStageData,
  want: CatalogStageData,
): Partial<CatalogStageData> | null {
  const drift: Partial<CatalogStageData> = {};
  if (found.name !== want.name) drift.name = want.name;
  if (found.color !== want.color) drift.color = want.color;
  if (found.sortOrder !== want.sortOrder) drift.sortOrder = want.sortOrder;
  if (found.systemState !== want.systemState) drift.systemState = want.systemState;
  if (found.outcome !== want.outcome) drift.outcome = want.outcome;
  if (found.resultIssued !== want.resultIssued) drift.resultIssued = want.resultIssued;
  if (JSON.stringify(found.readOnlyFields) !== JSON.stringify(want.readOnlyFields)) {
    drift.readOnlyFields = want.readOnlyFields;
  }
  if (found.isInitial !== want.isInitial) drift.isInitial = want.isInitial;
  return Object.keys(drift).length > 0 ? drift : null;
}
