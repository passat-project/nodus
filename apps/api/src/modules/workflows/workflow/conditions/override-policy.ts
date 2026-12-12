import type { ProjectRole, TransitionBlockReason, WorkflowValidator } from '@nodus/contracts';

/**
 * Политика обхода проверок общей выборки (#635): `forbidden` — не обходит
 * никто (даже task.override_gate); `default` — руководство проекта записи
 * (руководитель/помощники) ∪ обладатели `task.override_gate` ∪ доп.
 * сотрудники ∪ держатели роли в проекте. Причина обязательна всегда — её
 * требует движок (409 → причина → история записи и проекта). Чистая функция:
 * факты субъекта собирают адаптеры категорий, движок только применяет.
 */

/** Факты субъекта, нужные политике (подмножество WorkflowActorSubject). */
export interface OverrideSubject {
  /** Обладатель `task.override_gate` (нет флага — false). */
  canOverrideGates?: boolean;
  /** Роли актора в проекте записи: `manager`/`assistant` — руководство. */
  projectRoles?: ReadonlySet<ProjectRole>;
}

/** Системные виды гейтов без собственной настройки обхода (#378, #1440). */
export const LEGACY_GATE_KINDS = new Set([
  'no_open_subtasks',
  'checklist_complete',
  'fields_required',
  'time_logged',
  'result_present',
  'result_files',
  'decider_vacant',
]);

export function isConditionGateKind(kind: string): boolean {
  return kind === 'records' || kind === 'formula';
}

/** Руководство проекта записи: руководитель или помощник (#635). */
export function isProjectManagement(subject: OverrideSubject): boolean {
  return (
    subject.projectRoles?.has('manager') === true || subject.projectRoles?.has('assistant') === true
  );
}

/**
 * Пропустят ли актора непройденные проверки. Для прежних/системных гейтов
 * (включая `decider_vacant`, #1440) — только `task.override_gate`; для
 * `records`/`formula` — политика каждого непройденного (`forbidden` где-то =
 * не пускает никого). Прежние и новые проверяются независимо: право на все
 * не-политические причины И допуск политики всех новых. `validators` вызывающий
 * фильтрует до непройденных (`failedValidatorsOf`): пройденная проверка прав
 * не даёт и не отбирает.
 */
export function overrideAllowed(
  failed: readonly TransitionBlockReason[],
  validators: readonly WorkflowValidator[],
  subject: OverrideSubject,
  actorId: string,
): { allowed: boolean; forbidden: boolean } {
  const failedKinds = new Set(failed.map((reason) => reason.kind));
  // Любая причина без собственной политики обхода (прежние гейты, decider_vacant,
  // scheme_milestone и т.д.) fail-closed требует явного права canOverrideGates (#1440).
  const nonPolicyFailed = [...failedKinds].some((kind) => !isConditionGateKind(kind));
  const gates = validators.filter(
    (validator): validator is Extract<WorkflowValidator, { kind: 'records' | 'formula' }> =>
      isConditionGateKind(validator.kind) && failedKinds.has(validator.kind),
  );
  // forbidden перекрывает всё: даже обладатель права не проходит.
  if (gates.some((gate) => gate.override.mode === 'forbidden')) {
    return { allowed: false, forbidden: true };
  }
  let policyAllows = true;
  if (gates.length > 0) {
    // Актор должен иметь допуск обхода на КАЖДУЮ непройденную проверку, а не на одну из них.
    policyAllows = gates.every(
      (gate) =>
        subject.canOverrideGates === true ||
        isProjectManagement(subject) ||
        gate.override.extraUserIds.includes(actorId) ||
        (gate.override.projectRole !== undefined &&
          subject.projectRoles?.has(gate.override.projectRole) === true),
    );
  }
  const nonPolicyAllows = !nonPolicyFailed || subject.canOverrideGates === true;
  return { allowed: nonPolicyAllows && policyAllows, forbidden: false };
}
