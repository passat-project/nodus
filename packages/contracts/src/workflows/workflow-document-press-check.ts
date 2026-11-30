import { customFieldIdOfKey } from '../custom-fields/custom-field-key.js';
import type { CustomFieldDefinition } from '../custom-fields/custom-field.schemas.js';
import type { ProcessCategory } from './process-type.schemas.js';
import { WORKFLOW_ROLES_BY_CATEGORY } from './workflow-roles.js';
import type {
  WorkflowDraftStage,
  WorkflowDraftTransition,
  WorkflowProblem,
} from './workflow-document.schemas.js';

export interface PressCheckOptions {
  category?: ProcessCategory;
  customFields?: { active: ReadonlySet<string>; inType?: ReadonlySet<string> };
  definitions?: readonly Pick<CustomFieldDefinition, 'id' | 'type'>[];
  /** Стадии документа (#463): у письма сбор до регистрации невозможен —
   *  стадия `backlog` («Новые») ещё не дала учтённого письма. Без стадий
   *  проверка пропускается (старые вызовы и тесты остаются валидными). */
  stages?: readonly Pick<WorkflowDraftStage, 'id' | 'systemState'>[];
}

function error(code: WorkflowProblem['code'], transitionId: string): WorkflowProblem {
  return { code, severity: 'error', transitionId };
}

/** Категории, у которых есть хост сбора отметок `WorkflowPressHost`:
 *  задачи и письма (#463). Категория без хоста раундов не получает —
 *  публикация такую настройку не пропускает. */
const PRESS_CATEGORIES: readonly ProcessCategory[] = ['task', 'letter'];

/**
 * Проверка настройки «Кнопку жмут несколько» (#434) — до публикации, чтобы
 * несохранённая или неисполнимая настройка не давала «0 участников» в проде:
 * только категории с хостом сбора (задачи, письма #463), непустые источники,
 * источники своей категории (у письма нет соисполнителей), роли/поля своей
 * категории, обычная кнопка-действие из конкретного статуса, одна
 * коллективная кнопка на статус (карточка показывает один раунд) и у письма —
 * не стадия до регистрации (#463).
 */
export function checkPressRules(
  transitions: readonly WorkflowDraftTransition[],
  opts: PressCheckOptions,
): WorkflowProblem[] {
  const problems: WorkflowProblem[] = [];
  const byStage = new Map<string, number>();
  for (const transition of transitions) {
    const press = transition.press;
    if (!press) continue;
    const ref = transition.id;
    if (opts.category && !PRESS_CATEGORIES.includes(opts.category)) {
      problems.push(error('press_not_in_category', ref));
    }
    if (press.sources.length === 0) problems.push(error('press_source_empty', ref));
    if (
      transition.fromStageId === null ||
      transition.fromStageId === transition.toStageId ||
      transition.display === 'menu' ||
      transition.intent !== 'action'
    ) {
      problems.push(error('press_button_invalid', ref));
    }
    const stageKey = transition.fromStageId ?? '*';
    byStage.set(stageKey, (byStage.get(stageKey) ?? 0) + 1);

    // У письма нет соисполнителей (#463): источники задачи ему не подходят,
    // иначе публикация обещала бы участников, которых хост не развернёт.
    if (
      opts.category === 'letter' &&
      press.sources.some(
        (source) => source.kind === 'coexecutors' || source.kind === 'assignee_and_coexecutors',
      )
    ) {
      problems.push(error('press_source_invalid', ref));
    }

    // Письмо до регистрации (#463, security): стадия `backlog` — «Новые»,
    // письма ещё нет в учёте, а сбор уже рассылал бы «Нужно сдать» и создавал
    // вечный кворум из тех, кто карточку открыть не может. Нового кода не
    // вводим: для кнопки это недопустимое место участников — тот же
    // `press_source_invalid`, что у задач-источников.
    if (opts.category === 'letter' && opts.stages && transition.fromStageId !== null) {
      const from = opts.stages.find((stage) => stage.id === transition.fromStageId);
      if (from?.systemState === 'backlog') {
        problems.push(error('press_source_invalid', ref));
      }
    }

    for (const source of press.sources) {
      if (source.kind === 'role' && opts.category) {
        const allowed = new Set(WORKFLOW_ROLES_BY_CATEGORY[opts.category]);
        if (source.roles.some((role) => !allowed.has(role))) {
          problems.push(error('press_role_not_in_category', ref));
        }
      }
      if (source.kind === 'field') {
        const id = customFieldIdOfKey(source.field);
        if (id === null) {
          problems.push(error('press_field_not_user', ref));
        } else {
          const definition = opts.definitions?.find((item) => item.id === id);
          if (definition && definition.type !== 'user' && definition.type !== 'users') {
            problems.push(error('press_field_not_user', ref));
          }
          if (opts.customFields) {
            if (!opts.customFields.active.has(id)) {
              problems.push(error('press_field_not_user', ref));
            } else if (opts.customFields.inType && !opts.customFields.inType.has(id)) {
              problems.push(error('press_field_not_user', ref));
            }
          }
        }
      }
    }
  }
  const seen = new Set<string>();
  for (const [stage, count] of byStage) {
    if (count <= 1) continue;
    for (const transition of transitions) {
      if (!transition.press || (transition.fromStageId ?? '*') !== stage) continue;
      if (seen.has(transition.id)) continue;
      seen.add(transition.id);
      problems.push(error('press_multiple_per_stage', transition.id));
    }
  }
  return problems;
}
