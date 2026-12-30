/* eslint-disable nodus-internal/max-lines-warn -- помощники выполнения перехода движка (окно, нумерация, гейты, #2038) */
import { ErrorCode, lockFieldFilled, windowWritableKeys } from '@nodus/contracts';

import type { TransactionClient } from '../../../../core/database/transaction-runner.js';
import { DomainException } from '../../../../core/errors/domain-exception.js';
import type {
  WorkflowActor,
  WorkflowActorSubject,
  WorkflowFormApplied,
  WorkflowFormMeta,
  WorkflowGateFacts,
  WorkflowStageChangeMeta,
} from '../../../../core/ports/workflow-entity.port.js';
import { interactiveWorkflowStepIds } from '../../../../core/ports/workflow-step-target.port.js';
import type { NumberSeriesService } from '../../numbering/number-series.service.js';
import type {
  NumberIssue,
  NumberPlan,
  NumberingFailure,
} from '../../../custom-fields/ports/number-issue.port.js';
import type { TransitionDef } from '../transition-rules.js';
import { checkFormInput, windowOf } from '../transition-form.js';
import type { TransitionChoice } from '../../ports/workflow-engine.port.js';
import type { TransitionFormInput } from '@nodus/contracts';
import type { WorkflowEntityRegistry } from './entity-adapter.registry.js';

export const EMPTY_APPLIED: WorkflowFormApplied = {
  fields: {},
  timeEntryId: null,
  result: null,
};

export const hasApplied = (applied: WorkflowFormApplied): boolean =>
  Object.keys(applied.fields).length > 0 || applied.timeEntryId !== null || applied.result !== null;

/** Подпись раздела «Причина / комментарий» окна (для блока в чате). */
export function commentLabelOf(t: TransitionDef): string | undefined {
  const section = t.form?.enabled ? t.form.sections.find((s) => s.kind === 'comment') : undefined;
  return section?.kind === 'comment' ? section.label : undefined;
}

/** Кнопка без обязательного окна не блокирует жест DnD/«Мой план». */
export function requiresWindow(t: TransitionDef): boolean {
  return windowOf(t.form, t.rules).required.length > 0;
}

/** Заменная кнопка DnD (#866, AUD-008): жест окно не открывает, поэтому
 *  исполнение кнопки с обязательным окном без формы — отказ 422, а не
 *  молчаливый переход в её стадию. */
export function assertFallbackWindow(t: TransitionDef): void {
  if (!requiresWindow(t)) return;
  const { sections } = windowOf(t.form, t.rules);
  const { missing } = checkFormInput(sections, {});
  throw new DomainException(
    ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID,
    'Transition window is required',
    { transitionId: t.id, missing, unexpected: [] },
  );
}

/** Коллективная кнопка под автоматикой (#448): шаг правила или кнопки её не
 *  нажимает — отметки ставят люди, иначе «переход по большинству» подменялся
 *  бы системой. Отказ — `WORKFLOW_TRANSITION_BLOCKED`, шаг получает причину
 *  `blocked`; публикация ловит такую настройку раньше
 *  (`step_transition_collective`). */
export function assertAutomationPress(
  picked: TransitionDef,
  automation: { depth: number; runSteps: boolean } | undefined,
): void {
  if (automation === undefined || !picked.press) return;
  throw new DomainException(
    ErrorCode.WORKFLOW_TRANSITION_BLOCKED,
    'Collective button needs people',
    {
      reasons: [],
    },
  );
}

/** Гварды коллективного нажатия (#434/#448) одним вызовом — для выбранной и
 *  для ИСПОЛНЯЕМОЙ кнопки: автоматика коллективную кнопку не жмёт (отметки
 *  ставят люди), человек — только через сбор отметок, переход выполняет
 *  движок при кворуме (`pressCompletion`). Нет раунда (источники пусты или
 *  старая задача) — кнопка работает как обычная. Запасная кнопка DnD/«Моего
 *  плана» проходит те же гварды: исполняется не всегда выбранная (#448). */
export function assertCollectivePress(
  t: TransitionDef,
  subject: Pick<WorkflowActorSubject, 'pressRoundExists'>,
  opts: {
    pressCompletion?: boolean;
    automation?: { depth: number; runSteps: boolean };
  },
): void {
  assertAutomationPress(t, opts.automation);
  if (!t.press || opts.pressCompletion === true || opts.automation !== undefined) return;
  if (subject.pressRoundExists === false) return;
  throw new DomainException(
    ErrorCode.WORKFLOW_TRANSITION_NOT_ALLOWED,
    'Collective transition requires press quorum',
  );
}

/** Сверка тела с эффективным окном кнопки (#380): лишнее/пропущенное
 *  обязательное — 422 (иначе обязательные разделы обходились бы пустым
 *  телом, а лишние поля писались мимо окна). */
export function assertFormAllowed(
  t: TransitionDef,
  form: TransitionFormInput | undefined,
  automation = false,
  extraAllowedStepIds?: ReadonlySet<string>,
  allowPressReturn = false,
): void {
  const { sections } = windowOf(t.form, t.rules);
  const allowed = interactiveWorkflowStepIds(t.rules.steps);
  if (extraAllowedStepIds) {
    for (const id of extraAllowedStepIds) allowed.add(id);
  }
  const checked = checkFormInput(sections, form ?? {}, allowed, { allowPressReturn });
  const missing = checked.missing;
  // Автоматический шаг перевода (#557) может записывать системный итог (`result`)
  // и комментарий (`comment`) даже на служебном переходе без включённого окна.
  const unexpected = automation
    ? checked.unexpected.filter((key) => key !== 'result' && key !== 'comment')
    : checked.unexpected;
  if (missing.length > 0 || unexpected.length > 0) {
    throw new DomainException(
      ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID,
      'Transition window input does not match its form',
      { transitionId: t.id, missing, unexpected },
    );
  }
}

/** Выбор кнопки (#378): явная (transitionId) — она; DnD/«Мой план» — первая
 *  без обязательного окна, иначе 422 (жест окно не открывает). */
export function pickTransition(
  candidates: readonly TransitionDef[],
  choice: TransitionChoice,
  form: TransitionFormInput | undefined,
  automation = false,
  extraAllowedStepIds?: ReadonlySet<string>,
  allowPressReturn?: (t: TransitionDef) => boolean,
): TransitionDef {
  if ('transitionId' in choice) {
    const picked = candidates[0]!;
    assertFormAllowed(
      picked,
      form,
      automation,
      extraAllowedStepIds,
      allowPressReturn ? allowPressReturn(picked) : false,
    );
    return picked;
  }
  const ordered = [...candidates].sort(
    (a, b) => Number(requiresWindow(a)) - Number(requiresWindow(b)),
  );
  const picked = ordered[0]!;
  if (requiresWindow(picked)) {
    const { sections } = windowOf(picked.form, picked.rules);
    const { missing } = checkFormInput(sections, {});
    throw new DomainException(
      ErrorCode.WORKFLOW_TRANSITION_FORM_INVALID,
      'Transition window is required',
      { transitionId: picked.id, missing, unexpected: [] },
    );
  }
  if (form && Object.keys(form).length > 0) {
    assertFormAllowed(
      picked,
      form,
      automation,
      extraAllowedStepIds,
      allowPressReturn ? allowPressReturn(picked) : false,
    );
  }
  return picked;
}

/** Вычисляет целевое `systemState = 'closed'` для окна перехода (fail-closed по `toStageId` и `route_if`, #2038). */
export function resolveFormTargetSystemState(
  stages: readonly { id: string; systemState: string }[],
  t: TransitionDef,
): string | undefined {
  const closed = new Set(stages.filter((s) => s.systemState === 'closed').map((s) => s.id));
  if (
    closed.has(t.toStageId) ||
    t.rules.steps.some((s) => s.kind === 'route_if' && closed.has(s.toStageId))
  ) {
    return 'closed';
  }
  return undefined;
}

/** Окно перехода (#380): одна граница у перехода и действия — состав ввода
 *  сверяет вызывающий (`assertFormAllowed`), здесь запись значений адаптером
 *  с ключами мимо замка записи (#496, Р4, В10). */
export async function applyWindowForm(
  adapter: ReturnType<WorkflowEntityRegistry['get']>,
  tx: TransactionClient,
  entityId: string,
  actor: WorkflowActor,
  t: TransitionDef,
  form: TransitionFormInput | undefined,
  facts: WorkflowGateFacts,
  pressCompletion = false,
  automation = false,
  lastPressedUserId?: string,
  targetSystemState?: string,
): Promise<WorkflowFormApplied> {
  if (!form || Object.keys(form).length === 0) return EMPTY_APPLIED;
  const meta = formMetaOf(
    t,
    facts,
    pressCompletion,
    automation,
    lastPressedUserId,
    targetSystemState,
  );
  // Раздел «Трудозатраты» режима «если ещё не списаны»: сервер решает по уже
  // прочитанным под lock фактам `facts`, без лишнего повторного чтения (#1440).
  if (form.time && t.form?.enabled) {
    const section = t.form.sections.find((s) => s.kind === 'time');
    if (section?.kind === 'time' && section.mode === 'if_empty' && facts.spentMinutes > 0) {
      const rest = { ...form };
      delete rest.time;
      if (Object.keys(rest).length === 0) return EMPTY_APPLIED;
      return adapter.applyForm(tx, entityId, actor, rest, meta);
    }
  }
  return adapter.applyForm(tx, entityId, actor, form, meta);
}

/** Ключи окна, которые оно пишет мимо замка записи (#496, Р4, В10):
 *  настроенный раздел «Поля» и пустые поля из условия «Заполнены поля».
 *  Факты — состояние ДО окна (окно не даёт права писать закреплённое). */
export function formMetaOf(
  t: TransitionDef,
  facts: WorkflowGateFacts,
  pressCompletion = false,
  automation = false,
  lastPressedUserId?: string,
  targetSystemState?: string,
): WorkflowFormMeta {
  const { sections } = windowOf(t.form, t.rules);
  return {
    writableKeys: windowWritableKeys(sections, (key) => lockFieldFilled(key, facts)),
    ...(pressCompletion ? { pressCompletion: true } : {}),
    ...(lastPressedUserId ? { lastPressedUserId } : {}),
    ...(automation ? { automation: true } : {}),
    ...(targetSystemState ? { targetSystemState } : {}),
  };
}

/** Пост-функция «Присвоить номер» письма: номер из серии типа сущности.
 *  Пост-функции с `fieldId` (номер в атрибут-счётчик задачи, #630) этот
 *  путь не трогает — их выдаёт адаптер задач (Пакет B3 техплана).
 *  Передаёт `host` в `nextForType`, чтобы выдача фиксировалась в `number_assignments`
 *  и защищалась парциальным UNIQUE при `field_id IS NULL` (#1706, W17-04). */
export async function assignNumber(
  numbers: NumberSeriesService,
  tx: TransactionClient,
  subject: { typeId: string },
  t: TransitionDef,
  host?: { kind: 'task' | 'letter' | 'project'; id: string; actorId: string | null },
): Promise<WorkflowStageChangeMeta['numbering']> {
  if (!t.rules.steps.some((pf) => pf.kind === 'assign_number' && !pf.fieldId)) {
    return undefined;
  }
  return numbers.nextForType(
    tx,
    subject.typeId,
    new Date(),
    host
      ? {
          kind: host.kind,
          id: host.id,
          fieldId: null,
          actorId: host.actorId,
          source: 'transition',
          sourceLabel: t.name,
        }
      : undefined,
  );
}

function numberingException(failure: NumberingFailure): DomainException {
  if (failure.kind === 'empty') {
    return new DomainException(ErrorCode.NUMBER_SEGMENT_EMPTY, 'Number has an empty part', {
      fieldId: failure.fieldId,
      fieldName: failure.fieldName,
      segments: failure.segments,
      example: failure.example,
    });
  }
  return new DomainException(
    ErrorCode.NUMBER_CONTAINER_MISSING,
    `Number is not issued («${failure.fieldName}»)`,
    {
      fieldId: failure.fieldId,
      fieldName: failure.fieldName,
      reason: failure.reason,
      index: failure.index,
      name: failure.name,
    },
  );
}

/** План номеров кнопки: только `assign_number {fieldId}`, только поля без
 *  номера (кто первым заполнил — тот выдал). Письмо-серия — отдельный путь
 *  `assignNumber` (без fieldId). */
export async function planTransitionNumbers(
  tx: TransactionClient,
  numberIssue: NumberIssue,
  adapter: ReturnType<WorkflowEntityRegistry['get']>,
  entityId: string,
  picked: TransitionDef,
  opts: { confirmEmptyNumberParts?: boolean },
  actor: WorkflowActor,
): Promise<NumberPlan> {
  const fieldIds = picked.rules.steps
    .filter(
      (pf): pf is { kind: 'assign_number'; fieldId: string } =>
        pf.kind === 'assign_number' && pf.fieldId !== undefined,
    )
    .map((pf) => pf.fieldId);
  if (fieldIds.length === 0 || !adapter.numberTarget) {
    return { ok: true, issue: async () => ({}) };
  }
  const target = await adapter.numberTarget(tx, entityId, actor);
  const empty = fieldIds.filter((fieldId) => {
    const value = target.sources.self[fieldId];
    return value === undefined || value === null || value === '';
  });
  if (empty.length === 0) return { ok: true, issue: async () => ({}) };
  const plan = await numberIssue.plan(tx, empty, target, {
    hostKind: target.host,
    source: 'transition',
    sourceLabel: picked.name,
    confirmEmpty: opts.confirmEmptyNumberParts === true,
  });
  if (!plan.ok) throw numberingException(plan.failure);
  return plan;
}

/** Номера кнопки (#630/#634) — один блок у перехода и у действия: план ВСЕХ
 *  номеров ИСПОЛНЯЕМОЙ кнопки — после окна (его значения видны вставкам),
 *  до смены стадии; нет места/пустая вставка — 409, действие откатывается
 *  целиком. Письмо-серия — отдельный путь `assignNumber` (без fieldId). */
export async function issueButtonNumbers(
  tx: TransactionClient,
  numberIssue: NumberIssue,
  adapter: ReturnType<WorkflowEntityRegistry['get']>,
  entityId: string,
  t: TransitionDef,
  opts: { confirmEmptyNumberParts?: boolean },
  actor: WorkflowActor,
  targetSystemState?: string,
): Promise<Record<string, string>> {
  const plan = await planTransitionNumbers(tx, numberIssue, adapter, entityId, t, opts, actor);
  const assigned = plan.ok ? await plan.issue(tx, entityId) : {};
  if (plan.ok && Object.keys(assigned).length > 0) {
    const meta = targetSystemState ? { targetSystemState } : undefined;
    await adapter.applyNumbers?.(tx, entityId, actor.id, assigned, meta);
  }
  return assigned;
}
