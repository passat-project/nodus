import type {
  RecordSelection,
  StageOutcome,
  StepCondition,
  StepPeople,
  StepText,
  WorkflowStep,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { plural } from '../../../shared/lib/format.js';

/**
 * Предпросмотр «что сделает кнопка» (#634): шаг словами — одной строкой, с
 * условием. Та же фраза — заголовок свёрнутой карточки шага, сводка строки
 * «Шаги» правой панели и список «Что сделает кнопка». Имена берутся из
 * справочников редактора (`StepPhraseLookups`); удалённое называется прямо.
 */
export interface StepPhraseLookups {
  fieldName(key: string): string | null;
  typeName(id: string): string | null;
  buttonName(typeId: string, transitionId: string): string | null;
  stageName(id: string): string | null;
  userName(id: string): string | null;
  templateName(id: string): string | null;
}

const p = () => ui.automation.steps.phrase;
const SEP = ' · ';

function quoted(name: string | null, fallback: string): string {
  return `«${name ?? fallback}»`;
}

export function outcomeLabel(outcome: StageOutcome): string {
  const o = ui.automation;
  return outcome === 'success'
    ? o.outcomeSuccess
    : outcome === 'cancelled'
      ? o.outcomeCancelled
      : o.outcomeRejected;
}

/** «Подзадачи этой задачи · типа «Задание»». */
export function selectionPhrase(selection: RecordSelection, l: StepPhraseLookups): string {
  const parts: string[] = [ui.automation.condition.subjects[selection.subject.kind]];
  if (selection.subject.kind === 'ref_field') {
    parts[0] = `${parts[0]} ${quoted(l.fieldName(selection.subject.field), p().deletedField)}`;
  }
  for (const predicate of selection.where) {
    if (predicate.kind === 'type_is') {
      parts.push(`${p().typed} ${quoted(l.typeName(predicate.typeId), p().deletedType)}`);
    } else if (predicate.kind === 'type_in') {
      const names = predicate.typeIds.map((id) => quoted(l.typeName(id), p().deletedType));
      parts.push(`${p().typed} ${names.join(', ')}`);
    } else {
      parts.push(ui.automation.condition.predicates[predicate.kind].toLowerCase());
    }
  }
  return parts.join(' ');
}

export function peoplePhrase(people: StepPeople, l: StepPhraseLookups): string {
  const s = ui.automation.steps;
  switch (people.kind) {
    case 'users':
      return people.userIds.map((id) => l.userName(id) ?? '…').join(', ') || s.peopleUsersEmpty;
    case 'field':
      return quoted(l.fieldName(people.field), p().deletedField);
    case 'record':
      return s.recordRoles[people.role].toLowerCase();
    case 'project_role':
      return ui.automation.deciders.projectRole[people.role].toLowerCase();
    case 'project_type_role':
      return quoted(l.fieldName(`cf.${people.fieldId}`), p().deletedField);
    case 'manager_of':
      return s.managerOf[people.of].toLowerCase();
    case 'role':
      return people.roles.map((role) => ui.automation.roles[role].toLowerCase()).join(', ');
  }
}

function conditionPhrase(condition: StepCondition | null, l: StepPhraseLookups): string | null {
  if (!condition) return null;
  if (condition.kind === 'formula') return p().ifFormula;
  const q = condition.query;
  const quantifier = ui.automation.condition.quantifiers[q.quantifier].toLowerCase();
  return `${p().ifRecords} ${selectionPhrase(q, l).toLowerCase()} — ${quantifier}`;
}

function textPreview(text: StepText): string {
  if (text.kind === 'formula') return ui.automation.steps.textModes.formula.toLowerCase();
  const trimmed = text.text.trim();
  return trimmed.length > 40 ? `«${trimmed.slice(0, 40)}…»` : `«${trimmed}»`;
}

/** Фраза одного шага без условия. */
function bodyPhrase(step: WorkflowStep, l: StepPhraseLookups): string {
  const s = ui.automation.steps;
  switch (step.kind) {
    case 'route_if':
      return `${p().routeIf} ${quoted(l.stageName(step.toStageId), '…')}`;
    case 'route_if_accept_required':
      return s.route_if_accept_required;
    case 'assign_number':
      return step.fieldId
        ? `${p().assignNumber} ${quoted(l.fieldName(`cf.${step.fieldId}`), p().deletedField)}`
        : s.assign_number;
    case 'set_fields': {
      if (step.writes.length === 0) return p().setFieldsNone;
      const names = step.writes.map((write) =>
        quoted(
          write.field === 'deadline' || write.field === 'priority'
            ? s.systemFields[write.field]
            : l.fieldName(write.field),
          p().deletedField,
        ),
      );
      return `${p().setFields} ${names.join(', ')}${SEP}${selectionPhrase(step.target, l)}`;
    }
    case 'set_participants': {
      const parts: string[] = [];
      if (step.assignee) parts.push(`${p().assign}: ${peoplePhrase(step.assignee, l)}`);
      if (step.coexecutors) parts.push(`${p().coexecutors}: ${peoplePhrase(step.coexecutors, l)}`);
      if (step.observers) parts.push(`${p().observers}: ${peoplePhrase(step.observers, l)}`);
      if (parts.length === 0) return p().participantsNone;
      const text = parts.join('; ');
      return `${text.charAt(0).toUpperCase()}${text.slice(1)}${SEP}${selectionPhrase(step.target, l)}`;
    }
    case 'link_records':
      return `${p().link} (${s.relations[step.relation].toLowerCase()}) ${p().with}: ${selectionPhrase(step.target, l).toLowerCase()}`;
    case 'transition': {
      const head =
        step.to.kind === 'outcome'
          ? `${p().transitionOutcome} «${outcomeLabel(step.to.outcome)}»`
          : (() => {
              const button = l.buttonName(step.to.typeId, step.to.transitionId);
              return button
                ? `${p().transitionButton} «${button}» ${p().typed} ${quoted(l.typeName(step.to.typeId), p().deletedType)}`
                : p().transitionNone;
            })();
      const cascade = step.runTargetSteps ? `${SEP}${p().cascade}` : '';
      return `${head}${SEP}${selectionPhrase(step.target, l)}${cascade}`;
    }
    case 'for_each':
      return `${p().forEach}: ${selectionPhrase(step.target, l).toLowerCase()} — ${step.steps.length} ${plural(step.steps.length, p().nestedCount)}`;
    case 'notify':
      return step.recipients.length === 0
        ? p().notifyNone
        : `${p().notify}: ${step.recipients.map((people) => peoplePhrase(people, l)).join(', ')}${SEP}${textPreview(step.text)}`;
    case 'post_message':
      return `${p().postMessage} ${s.channels[step.to].toLowerCase()}${SEP}${textPreview(step.text)}`;
    case 'create_tasks': {
      const t = ui.automation.templates;
      const parts = [
        `${t.phrase.create} ${quoted(step.templateId ? l.templateName(step.templateId) : null, t.phrase.deletedTemplate)}`,
        t.step.places[step.place.kind].toLowerCase(),
      ];
      if (step.mode.kind === 'per_value') parts.push(t.phrase.perValue);
      if (step.untilClosed) parts.push(t.phrase.guard);
      return parts.join(SEP);
    }
    case 'create_folders_from_tree':
      return s.kinds.create_folders_from_tree;
    case 'add_registry_row':
      return ui.registries.steps.addRow;
    case 'update_registry_row':
      return ui.registries.steps.updateRow;
    case 'delete_registry_row':
      return ui.registries.steps.deleteRow;
  }
}

/** Фраза шага с условием: «Завершить с итогом «Выполнена» · … · если …». */
export function stepPhrase(step: WorkflowStep, l: StepPhraseLookups): string {
  const body = bodyPhrase(step, l);
  const condition = 'condition' in step ? conditionPhrase(step.condition, l) : null;
  return condition ? `${body}${SEP}${condition}` : body;
}

/** Все шаги кнопки словами, в порядке исполнения. */
export function stepsPreview(steps: readonly WorkflowStep[], l: StepPhraseLookups): string[] {
  return steps.map((step) => stepPhrase(step, l));
}
