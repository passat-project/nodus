import { customFieldIdOfKey } from '../custom-fields/custom-field-key.js';
import type {
  WorkflowDraftDocument,
  WorkflowDraftTransition,
  WorkflowProblem,
} from './workflow-document.schemas.js';

/**
 * Проверки источников решающих (#433): ошибки запрещают публикацию.
 * Чистая функция без I/O (как остальные проверки документа, ADR-0021): типы
 * атрибутов приходят снаружи. Удалённость и привязка атрибутов к типу
 * проверяются общим `checkKey` документа — здесь только то, чего он не знает.
 */

export interface DeciderCheckOptions {
  /** Определения атрибутов области: тип нужен для «поле-Сотрудник(и)». */
  definitions?: readonly { id: string; type: string }[];
}

function error(
  code: WorkflowProblem['code'],
  refs: Pick<WorkflowProblem, 'transitionId' | 'actionId'>,
): WorkflowProblem {
  return { code, severity: 'error', ...refs };
}

/** Гейты и разделы окна, для которых нужны права участника задачи
 *  (`canEdit`/`canLogTime`/`canCheck`). Решающий вне задачи их не получит —
 *  такой маршрут публиковать нельзя (O4 плана #433). */
const RIGHTS_VALIDATORS = new Set([
  'checklist_complete',
  'fields_required',
  'time_logged',
  'result_present',
  'result_files',
]);
const RIGHTS_SECTIONS = new Set(['fields', 'time', 'result', 'result_files']);

export function checkDeciderRules(
  doc: WorkflowDraftDocument,
  opts: DeciderCheckOptions,
  problems: WorkflowProblem[],
): void {
  const definitions = new Map((opts.definitions ?? []).map((d) => [d.id, d.type]));

  // Решающие есть и у действия без смены статуса (#633/#634): источник,
  // окно и права проверяются теми же правилами, что у перехода.
  const owners: {
    rules: WorkflowDraftTransition['rules'];
    form: WorkflowDraftTransition['form'];
    ref: Pick<WorkflowProblem, 'transitionId' | 'actionId'>;
  }[] = [
    ...doc.transitions.map((t) => ({ rules: t.rules, form: t.form, ref: { transitionId: t.id } })),
    ...(doc.actions ?? []).map((a) => ({ rules: a.rules, form: a.form, ref: { actionId: a.id } })),
  ];

  for (const owner of owners) {
    const deciders = owner.rules.conditions.filter((c) => c.kind === 'decider_in');
    if (deciders.length === 0) continue;

    for (const condition of deciders) {
      const source = condition.source;
      if (source.kind === 'field') {
        const fieldId = customFieldIdOfKey(source.field);
        if (fieldId === null) continue;
        if (definitions.size > 0) {
          const type = definitions.get(fieldId);
          if (type !== 'user' && type !== 'users') {
            problems.push(error('decider_field_not_user', owner.ref));
          }
        }
      }
      if (source.kind === 'employees' && source.userIds.length === 0) {
        problems.push(error('decider_source_empty', owner.ref));
      }
    }

    // Кнопка, доступная ТОЛЬКО решающим, не должна требовать прав участника:
    // иначе решающий увидит кнопку, но окно вернёт 403 (O4).
    const onlyDeciders = owner.rules.conditions.every((c) => c.kind === 'decider_in');
    const sections = owner.form?.enabled ? owner.form.sections : [];
    const needsParticipantRights =
      owner.rules.validators.some((v) => RIGHTS_VALIDATORS.has(v.kind)) ||
      sections.some((s) => RIGHTS_SECTIONS.has(s.kind));
    if (onlyDeciders && needsParticipantRights) {
      problems.push(error('decider_window_needs_rights', owner.ref));
    }
  }
}
