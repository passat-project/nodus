import { customFieldIdOfKey } from '../custom-fields/custom-field-key.js';
import type { CustomFieldDefinition } from '../custom-fields/custom-field.schemas.js';
import type { FormulaHostKind } from '../custom-fields/formula.js';
import { checkFormulaShape } from '../custom-fields/formula-validation.js';
import { ui } from '../i18n/ru.js';
import { checkQuery } from './workflow-document-condition-check.js';
import type { WorkflowCheckOptions } from './workflow-document-check.js';
import type { WorkflowDraftDocument, WorkflowProblem } from './workflow-document.schemas.js';
import {
  RECORD_RULE_EVENTS,
  WORKFLOW_RULE_EVENTS_BY_CATEGORY,
  type WorkflowRule,
  type WorkflowRuleEvent,
} from './workflow-rules.schemas.js';

/**
 * Проверки правил процесса (#448) — часть общей проверки
 * `checkWorkflowDocument` (одна грамматика редактора и сервера): пустые шаги,
 * событие вне категории маршрута, статус события не из документа, удалённый
 * атрибут события, уволенный владелец правила, формула-условие вне грамматики.
 * Два включённых правила на одно событие с пересекающимися условиями —
 * предупреждение: сработают оба, это законно, но настройщик должен видеть
 * пересечение. Условия одного — подмножество условий другого: правило без
 * условий пересекается с любым (оно ловит все записи события).
 *
 * Шаги правил проверяются общей грамматикой шагов (`checkStepProblems`):
 * у правила нет «до смены статуса», поэтому шаги правила — как шаги действия.
 * Условия правила — общая выборка #635 и формула (тот же язык, что у шага).
 */
export function checkRuleProblems(
  doc: WorkflowDraftDocument,
  opts: WorkflowCheckOptions,
): WorkflowProblem[] {
  const rules = doc.rules ?? [];
  if (rules.length === 0 || !opts.category) return [];
  const problems: WorkflowProblem[] = [];
  const definitionsById = new Map(
    (opts.definitions ?? []).map((definition) => [definition.id, definition]),
  );
  const stageIds = new Set(doc.stages.map((stage) => stage.id as string));
  const host: FormulaHostKind =
    opts.category === 'letter' ? 'letter' : opts.category === 'project' ? 'project' : 'task';

  for (const rule of rules) {
    const refs = { ruleId: rule.id };
    const isRegistryRule =
      rule.event.kind === 'registry_row_created' ||
      rule.event.kind === 'registry_row_updated' ||
      rule.event.kind === 'registry_row_deleted';
    const ruleHost: FormulaHostKind = isRegistryRule ? 'registry_row' : host;
    if (rule.steps.length === 0) {
      problems.push({ code: 'rule_steps_empty', severity: 'error', ...refs });
    }
    checkRuleEvent(rule, { stageIds, definitionsById, opts, problems });
    checkRuleOwner(rule, opts, problems);
    for (const condition of rule.conditions) {
      if (condition.kind === 'records') {
        checkQuery(condition.query, refs, opts, definitionsById, problems);
        continue;
      }
      const issue = checkFormulaShape(condition.formula, ruleHost)[0];
      if (issue) {
        problems.push({
          code: 'formula_invalid',
          severity: 'error',
          ...refs,
          detail: `${ruleLabel(rule)}: ${ui.formulas.shapeIssues[issue.code]}`,
        });
      }
    }
  }

  // Пересечение правил: событие совпадает (вид и параметры), а условия одного
  // — подмножество условий другого. Предупреждение, не ошибка.
  const enabled = rules.filter((rule) => rule.enabled !== false);
  for (let i = 0; i < enabled.length; i += 1) {
    for (let j = i + 1; j < enabled.length; j += 1) {
      const first = enabled[i]!;
      const second = enabled[j]!;
      if (
        sameEvent(first.event, second.event) &&
        (conditionsSubset(first, second) || conditionsSubset(second, first))
      ) {
        problems.push({ code: 'rule_overlap', severity: 'warning', ruleId: second.id });
      }
    }
  }
  return problems;
}

/** Факты события правила: категория, статусы документа, атрибуты. */
interface RuleEventContext {
  stageIds: ReadonlySet<string>;
  definitionsById: ReadonlyMap<string, Pick<CustomFieldDefinition, 'id' | 'type' | 'settings'>>;
  opts: WorkflowCheckOptions;
  problems: WorkflowProblem[];
}

function checkRuleEvent(rule: WorkflowRule, ctx: RuleEventContext): void {
  const event = rule.event;
  const refs = { ruleId: rule.id };
  // Проверяем допустимость события по категории маршрута (#448, #856):
  // настройка, которую движок принял бы, но не исполнил, — ошибка публикации.
  const allowedEvents: readonly string[] = ctx.opts.category
    ? WORKFLOW_RULE_EVENTS_BY_CATEGORY[ctx.opts.category]
    : RECORD_RULE_EVENTS;
  if (!allowedEvents.includes(event.kind)) {
    ctx.problems.push({ code: 'rule_event_not_in_category', severity: 'error', ...refs });
    return;
  }
  if (event.kind === 'stage_reached' && !ctx.stageIds.has(event.stageId)) {
    ctx.problems.push({ code: 'rule_stage_unknown', severity: 'error', ...refs });
  }
  if (
    (event.kind === 'field_changed' || event.kind === 'node_field_changed') &&
    !fieldKnown(event.field, ctx)
  ) {
    ctx.problems.push({ code: 'rule_field_unknown', severity: 'error', ...refs });
  }
  if (
    (event.kind === 'node_created' || event.kind === 'node_field_changed') &&
    ctx.opts.conditionNodeKindFacts &&
    !ctx.opts.conditionNodeKindFacts.has(event.kindId)
  ) {
    ctx.problems.push({ code: 'condition_folder_type_unknown', severity: 'error', ...refs });
  }
  if (
    (event.kind === 'registry_row_created' ||
      event.kind === 'registry_row_updated' ||
      event.kind === 'registry_row_deleted') &&
    !UUID_RE.test(event.registryId)
  ) {
    ctx.problems.push({ code: 'rule_registry_missing', severity: 'error', ...refs });
  }
}

/** Владелец правила (#448): уволенный владелец — ошибка публикации (правило
 *  отключилось бы после сбоев, а уведомление уходило бы в никуда), у
 *  включённого правила без владельца — предупреждение: работает, но
 *  отвечать за сбои некому. Без факта живых сотрудников проверка толерантна
 *  (старые вызовы и редактор до загрузки справочника). */
function checkRuleOwner(
  rule: WorkflowRule,
  opts: WorkflowCheckOptions,
  problems: WorkflowProblem[],
): void {
  if (rule.ownerId === null) {
    if (rule.enabled !== false) {
      problems.push({ code: 'rule_owner_missing', severity: 'warning', ruleId: rule.id });
    }
    return;
  }
  if (opts.activeUserIds && !opts.activeUserIds.has(rule.ownerId)) {
    problems.push({ code: 'rule_owner_inactive', severity: 'error', ruleId: rule.id });
  }
}

/** Атрибут события существует: без фактов реестра проверка толерантна
 *  (старые вызовы и редактор до загрузки справочника). */
function fieldKnown(field: string, ctx: RuleEventContext): boolean {
  const id = customFieldIdOfKey(field);
  if (id === null) return false;
  if (ctx.opts.customFields) return ctx.opts.customFields.active.has(id);
  return ctx.definitionsById.size === 0 || ctx.definitionsById.has(id);
}

/** Событие совпадает целиком: вид и параметры (ключи схемы фиксированы). */
function sameEvent(first: WorkflowRuleEvent, second: WorkflowRuleEvent): boolean {
  return eventKey(first) === eventKey(second);
}

/** Регулярка UUID для проверки заполненного реестра в черновике события правила. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function eventKey(event: WorkflowRuleEvent): string {
  return [
    event.kind,
    'stageId' in event ? event.stageId : '',
    'field' in event ? event.field : '',
    'kindId' in event ? event.kindId : '',
    'statusId' in event ? event.statusId : '',
    'registryId' in event ? event.registryId : '',
  ].join('\u0000');
}

/** Условия одного правила — подмножество условий другого (сравнение по
 *  JSON-строке каждого условия): пустой набор — подмножество любого, иначе
 *  каждое условие первого обязано найтись во втором. */
function conditionsSubset(first: WorkflowRule, second: WorkflowRule): boolean {
  if (first.conditions.length === 0) return true;
  if (first.conditions.length > second.conditions.length) return false;
  const keys = new Set(second.conditions.map((condition) => JSON.stringify(condition)));
  return first.conditions.every((condition) => keys.has(JSON.stringify(condition)));
}

/** Подпись правила в детали проблемы: имя (пустое — id черновика). */
function ruleLabel(rule: WorkflowRule): string {
  const name = rule.name.trim();
  return name.length > 0 ? name : rule.id;
}
