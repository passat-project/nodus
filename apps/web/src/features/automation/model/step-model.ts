import type {
  CatalogStep,
  CatalogStepKind,
  ConditionQuery,
  ProcessCategory,
  RecordSelection,
  StepCondition,
  WorkflowDraftTransition,
  WorkflowNestedStep,
  WorkflowStep,
} from '@nodus/contracts';
import { STEP_LIMITS, isCatalogStep } from '@nodus/contracts';

type Rules = WorkflowDraftTransition['rules'];

/**
 * Модель раздела «Шаги» (#634): один список `rules.steps` у кнопки и
 * действия. «До смены статуса» (ветвление, номер) решаются при нажатии
 * раньше остальных — редактор показывает их отдельным блоком; порядок
 * имеет смысл только у шагов каталога, его и правит пользователь.
 */

/** Шаги «до смены статуса» — без порядка и условий. */
export function beforeStepsOf(rules: Rules): WorkflowStep[] {
  return rules.steps.filter((step) => !isCatalogStep(step));
}

/** Шаги каталога по порядку выполнения. */
export function catalogStepsOf(rules: Rules): CatalogStep[] {
  return rules.steps.filter(isCatalogStep);
}

/** Пересобрать список: «до смены статуса» — впереди (как исполняет движок). */
function withCatalog(rules: Rules, catalog: readonly CatalogStep[]): Rules {
  return { ...rules, steps: [...beforeStepsOf(rules), ...catalog] };
}

export function canAddStep(rules: Rules): boolean {
  return rules.steps.length < STEP_LIMITS.steps;
}

export function addCatalogStep(rules: Rules, step: CatalogStep): Rules {
  if (!canAddStep(rules)) return rules;
  return withCatalog(rules, [...catalogStepsOf(rules), step]);
}

export function updateCatalogStepAt(rules: Rules, index: number, step: CatalogStep): Rules {
  const catalog = catalogStepsOf(rules);
  if (index < 0 || index >= catalog.length) return rules;
  return withCatalog(
    rules,
    catalog.map((current, i) => (i === index ? step : current)),
  );
}

export function removeCatalogStepAt(rules: Rules, index: number): Rules {
  return withCatalog(
    rules,
    catalogStepsOf(rules).filter((_, i) => i !== index),
  );
}

export function moveCatalogStep(rules: Rules, from: number, to: number): Rules {
  const catalog = [...catalogStepsOf(rules)];
  if (from === to || to < 0 || to >= catalog.length) return rules;
  const [step] = catalog.splice(from, 1);
  catalog.splice(to, 0, step!);
  return withCatalog(rules, catalog);
}

const SELF: RecordSelection = { subject: { kind: 'self' }, where: [], excludeHost: false };
const SUBTASKS: RecordSelection = { subject: { kind: 'subtasks' }, where: [], excludeHost: false };

function newId(): string {
  return globalThis.crypto.randomUUID();
}

/** Новый шаг вида: разумная заготовка с учётом категории процесса (#634, #856). */
export function newCatalogStep(kind: CatalogStepKind, category: ProcessCategory): CatalogStep {
  const base = { id: newId(), condition: null } as const;
  switch (kind) {
    case 'set_fields':
      return { kind, ...base, target: SELF, writes: [] };
    case 'set_participants':
      return { kind, ...base, target: SELF, assignee: null, coexecutors: null, observers: null };
    case 'link_records':
      return {
        kind,
        ...base,
        target: { subject: { kind: 'folder_tasks' }, where: [], excludeHost: false },
        relation: 'relates',
        direction: 'out',
      };
    case 'transition':
      return {
        kind,
        ...base,
        target:
          category === 'task'
            ? SUBTASKS
            : { subject: { kind: 'project_tasks' }, where: [], excludeHost: false },
        to: { kind: 'outcome', outcome: 'success' },
        writes: [],
        comment: '',
        runTargetSteps: false,
      };
    case 'for_each':
      return {
        kind,
        ...base,
        target:
          category === 'task'
            ? SUBTASKS
            : { subject: { kind: 'project_tasks' }, where: [], excludeHost: false },
        steps: [],
      };
    case 'notify':
      return {
        kind,
        ...base,
        recipients:
          category === 'project'
            ? [{ kind: 'project_role', role: 'manager' }]
            : [{ kind: 'record', role: category === 'letter' ? 'creator' : 'assignee' }],
        text: { kind: 'text', text: '' },
      };
    case 'post_message':
      return {
        kind,
        ...base,
        to: category === 'project' ? 'project_channel' : 'record_chat',
        text: { kind: 'text', text: '' },
      };
    case 'create_tasks':
      return {
        kind,
        id: base.id,
        condition: null,
        templateId: '',
        place: { kind: category === 'project' ? 'project_root' : 'same_folder' },
        mode: { kind: 'single' },
        untilClosed: true,
      };
    case 'create_folders_from_tree':
      return { kind, ...base };
    case 'add_registry_row':
      return {
        kind,
        ...base,
        registryId: '',
        writes: [],
      };
    case 'update_registry_row':
      return {
        kind,
        ...base,
        registryId: '',
        scope: 'self',
        where: [],
        match: 'latest',
        writes: [],
      };
    case 'delete_registry_row':
      return {
        kind,
        ...base,
        registryId: '',
        scope: 'self',
        where: [],
        match: 'latest',
      };
  }
}

/** Шаги, которые можно вложить в «для каждой записи». */
export const NESTED_STEP_KINDS = [
  'set_fields',
  'set_participants',
  'link_records',
  'transition',
  'notify',
  'post_message',
  'create_tasks',
] as const satisfies readonly WorkflowNestedStep['kind'][];

export function newNestedStep(
  kind: (typeof NESTED_STEP_KINDS)[number],
  category: ProcessCategory = 'task',
): WorkflowNestedStep {
  return newCatalogStep(kind, category) as WorkflowNestedStep;
}

/** Выборка шага ↔ запрос конструктора #635 (квантор шагу не нужен). */
export function selectionAsQuery(selection: RecordSelection): ConditionQuery {
  return { ...selection, quantifier: 'all' };
}

export function queryAsSelection(query: ConditionQuery, excludeHost = false): RecordSelection {
  return { subject: query.subject, where: query.where, excludeHost };
}

/** Новое условие «если» шага по записям; формула-условие появляется только
 *  с заданной формулой (диалог формулы), как проверка-формула (#635). */
export function newRecordsCondition(): StepCondition {
  return { kind: 'records', query: { subject: { kind: 'self' }, where: [], quantifier: 'all' } };
}
