/* eslint-disable nodus-internal/max-lines-warn -- #463 расширил реестр одной ответственности; разрез — долг #785 */
import type { CatalogStep, ConditionSubjectKind, WorkflowNestedStep } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { ModeChoices, SwitchRow } from '../../../../../shared/ui/panel/panel-kit.js';
import { queryAsSelection, selectionAsQuery } from '../../../model/step-model.js';
import { PhraseRow } from './condition-phrase.js';
import { ConditionQueryRows } from './condition-query-editor.js';
import type { StepCardProps } from './step-card.js';
import { CreateTasksRows } from './step-create-tasks.js';
import { NestedSteps } from './step-nested.js';
import { StepPeopleEditor } from './step-people-editor.js';
import { StepTextEditor, StepTransitionTargetEditor } from './step-parts.js';
import { RegistryStepRows } from './step-registry-rows.js';
import { StepWritesEditor } from './step-writes-editor.js';

/** Что шаг умеет менять — субъекты выборки (как проверка публикации). */
const TASK_SUBJECTS: readonly ConditionSubjectKind[] = [
  'self',
  'parent_task',
  'subtasks',
  'relations',
  'folder_tasks',
  'project_tasks',
  'folder_type_tasks',
  'ref_field',
];
/** Задачи, созданные шагами из этой записи (#635, #436): множество задач —
 *  его меняют участники, перевод и «для каждой записи»; связь его не задаёт
 *  (у связи другая сторона — эта запись). */
const ORIGIN_SUBJECTS: readonly ConditionSubjectKind[] = [...TASK_SUBJECTS, 'created_from_this'];
function subjectsOf(kind: CatalogStep['kind']): readonly ConditionSubjectKind[] | undefined {
  if (kind === 'set_fields') return undefined;
  if (kind === 'link_records') return TASK_SUBJECTS.filter((subject) => subject !== 'self');
  if (kind === 'for_each') return ORIGIN_SUBJECTS.filter((subject) => subject !== 'self');
  // Запись-источник (#436) — единичная запись: её меняют поля и перевод.
  if (kind === 'transition') return [...ORIGIN_SUBJECTS, 'created_source'];
  return ORIGIN_SUBJECTS;
}

/** Строки вида шага. */
const ROLE_LABEL = {
  assignee: ui.automation.steps.rowAssignee,
  coexecutors: ui.automation.steps.rowCoexecutors,
  observers: ui.automation.steps.rowObservers,
} as const;

export function StepBody<S extends CatalogStep | WorkflowNestedStep>(props: StepCardProps<S>) {
  const { step, category, typeId, types, readOnly } = props;
  const s = ui.automation.steps;
  const onChange = (next: CatalogStep | WorkflowNestedStep) => props.onChange(next as S);
  const target =
    'target' in step ? (
      <>
        <ConditionQueryRows
          query={selectionAsQuery(step.target)}
          category={category}
          typeId={typeId}
          readOnly={readOnly}
          subjects={subjectsOf(step.kind)}
          hideQuantifier
          onChange={(query) =>
            onChange({ ...step, target: queryAsSelection(query, step.target.excludeHost === true) })
          }
        />
        <PhraseRow label={s.rowExcludeHost}>
          <SwitchRow
            title={s.excludeHost}
            hint={s.excludeHostHint}
            checked={step.target.excludeHost === true}
            disabled={readOnly}
            onChange={(excludeHost) =>
              onChange({ ...step, target: { ...step.target, excludeHost } })
            }
          />
        </PhraseRow>
      </>
    ) : null;

  switch (step.kind) {
    case 'set_fields':
      return (
        <>
          {target}
          <PhraseRow label={s.rowFields}>
            <StepWritesEditor
              writes={step.writes}
              category={category}
              readOnly={readOnly}
              onChange={(writes) => onChange({ ...step, writes })}
            />
          </PhraseRow>
        </>
      );
    case 'set_participants':
      return (
        <>
          {target}
          {(['assignee', 'coexecutors', 'observers'] as const).map((role) => (
            <PhraseRow key={role} label={ROLE_LABEL[role]}>
              <StepPeopleEditor
                value={step[role]}
                readOnly={readOnly}
                allowNone
                ariaLabel={ROLE_LABEL[role]}
                category={category}
                onChange={(people) => onChange({ ...step, [role]: people })}
              />
              {role === 'assignee' && step.assignee ? (
                <span className="text-xs text-muted-foreground">{s.assigneeHint}</span>
              ) : null}
            </PhraseRow>
          ))}
        </>
      );
    case 'link_records':
      return (
        <>
          {target}
          <PhraseRow label={s.rowRelation}>
            <div className="flex min-w-0 flex-wrap gap-2">
              <Select
                value={step.relation}
                disabled={readOnly}
                onValueChange={(relation) =>
                  onChange({ ...step, relation: relation as typeof step.relation })
                }
              >
                <SelectTrigger className="w-44 min-w-0" aria-label={s.rowRelation}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" className="nokey">
                  {(['relates', 'blocks', 'precedes', 'duplicates'] as const).map((relation) => (
                    <SelectItem key={relation} value={relation}>
                      {s.relations[relation]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select
                value={step.direction}
                disabled={readOnly}
                onValueChange={(direction) =>
                  onChange({ ...step, direction: direction === 'in' ? 'in' : 'out' })
                }
              >
                <SelectTrigger className="w-60 min-w-0" aria-label={s.rowDirection}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" className="nokey">
                  <SelectItem value="out">{s.directions.out}</SelectItem>
                  <SelectItem value="in">{s.directions.in}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </PhraseRow>
        </>
      );
    case 'transition':
      return (
        <>
          {target}
          <PhraseRow label={s.rowTo}>
            <StepTransitionTargetEditor
              value={step.to}
              types={types}
              readOnly={readOnly}
              onChange={(to) => onChange({ ...step, to })}
            />
          </PhraseRow>
          <PhraseRow label={s.rowWindow}>
            <StepWritesEditor
              writes={step.writes}
              category={category}
              allowPriority={false}
              readOnly={readOnly}
              onChange={(writes) => onChange({ ...step, writes })}
            />
            <Input
              value={
                typeof step.comment === 'string'
                  ? step.comment
                  : step.comment.kind === 'text'
                    ? step.comment.text
                    : ''
              }
              disabled={readOnly}
              maxLength={2000}
              placeholder={s.commentPlaceholder}
              aria-label={s.rowComment}
              className="h-8 w-full"
              onChange={(event) => onChange({ ...step, comment: event.target.value })}
            />
            <span className="text-xs text-muted-foreground">{s.windowHint}</span>
          </PhraseRow>
          <PhraseRow label={s.rowCascade}>
            <SwitchRow
              title={s.cascade}
              hint={s.cascadeHint}
              checked={step.runTargetSteps}
              disabled={readOnly}
              onChange={(runTargetSteps) => onChange({ ...step, runTargetSteps })}
            />
          </PhraseRow>
        </>
      );
    case 'notify':
      return (
        <>
          <PhraseRow label={s.rowRecipients}>
            {step.recipients.map((people, index) => (
              <StepPeopleEditor
                key={`${people.kind}:${index}`}
                value={people}
                readOnly={readOnly}
                allowNone
                ariaLabel={s.rowRecipients}
                category={category}
                onChange={(next) =>
                  onChange({
                    ...step,
                    recipients: next
                      ? step.recipients.map((current, i) => (i === index ? next : current))
                      : step.recipients.filter((_, i) => i !== index),
                  })
                }
              />
            ))}
            {readOnly ? null : (
              <StepPeopleEditor
                key={`new:${step.recipients.length}`}
                value={null}
                readOnly={readOnly}
                ariaLabel={s.addRecipient}
                category={category}
                onChange={(next) =>
                  next && onChange({ ...step, recipients: [...step.recipients, next] })
                }
              />
            )}
          </PhraseRow>
          <PhraseRow label={s.rowText}>
            <StepTextEditor
              value={step.text}
              category={category}
              readOnly={readOnly}
              onChange={(text) => onChange({ ...step, text })}
            />
          </PhraseRow>
        </>
      );
    case 'post_message':
      return (
        <>
          <PhraseRow label={s.rowChannel}>
            <ModeChoices<'record_chat' | 'project_channel'>
              value={step.to}
              disabled={readOnly}
              ariaLabel={s.rowChannel}
              options={[
                {
                  value: 'record_chat',
                  label: s.channels.record_chat,
                  hint: s.channelHints.record_chat,
                },
                {
                  value: 'project_channel',
                  label: s.channels.project_channel,
                  hint: s.channelHints.project_channel,
                },
              ]}
              onChange={(to) => onChange({ ...step, to })}
            />
          </PhraseRow>
          <PhraseRow label={s.rowText}>
            <StepTextEditor
              value={step.text}
              category={category}
              readOnly={readOnly}
              onChange={(text) => onChange({ ...step, text })}
            />
          </PhraseRow>
          <PhraseRow label={s.rowAttach}>
            <SwitchRow
              title={s.attachEventResult}
              hint={s.attachEventResultHint}
              checked={step.attach === 'event_result'}
              disabled={readOnly}
              onChange={(on) => onChange({ ...step, attach: on ? 'event_result' : 'none' })}
            />
          </PhraseRow>
        </>
      );
    case 'create_tasks':
      return (
        <CreateTasksRows
          step={step}
          category={category}
          types={types}
          readOnly={readOnly}
          onChange={onChange}
        />
      );
    case 'for_each':
      return (
        <>
          {target}
          <PhraseRow label={s.rowNested}>
            <NestedSteps {...props} step={step} onChange={onChange} />
          </PhraseRow>
        </>
      );
    case 'add_registry_row':
    case 'update_registry_row':
    case 'delete_registry_row':
      return (
        <RegistryStepRows step={step} category={category} readOnly={readOnly} onChange={onChange} />
      );
  }
}
