import type { StepInputDescriptor } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { cn } from '@nodus/ui/lib/utils';
import { FileStack } from 'lucide-react';

import { TaskCreateStructure, useTaskCreateStructure } from '../../tasks/task-create-structure.js';
import { PeopleField } from '../../ui/people-field.js';
import {
  assigneeOf,
  SINGLE_STEP_KEY,
  type StepInputsValue,
  type StepInputValue,
} from './step-inputs.helpers.js';
import { StepRegistryForm } from './step-registry-form.js';
import { StepRowsInput } from './step-rows-input.js';
import { StepTaskForm } from './step-task-form.js';

export {
  initStepInputs,
  stepInputsBody,
  stepInputsComplete,
  useStepInputsState,
  type StepInputsValue,
  type StepInputValue,
} from './step-inputs.helpers.js';

/**
 * Окно дозаполнения (#436, #38 п.8): «Следующая задача: <шаблон>».
 * Галочки «Кому выдать» (папки областей, подразделения, поле) или выбор
 * сотрудников (`pickPeople`); у каждой отмеченной строки — свой исполнитель.
 */
export function StepInputsBlock({
  descriptors,
  value,
  disabled,
  onChange,
}: {
  descriptors: readonly StepInputDescriptor[];
  value: StepInputsValue;
  disabled: boolean;
  onChange: (value: StepInputsValue) => void;
}) {
  const w = ui.automation.templates.window;
  const patch = (stepId: string, next: StepInputValue) =>
    onChange({ ...value, [stepId]: { ...value[stepId], ...next } });
  const setAssignee = (stepId: string, key: string, userId: string | undefined) => {
    const current = { ...(value[stepId]?.assignees ?? {}) };
    if (userId) current[key] = userId;
    else delete current[key];
    patch(stepId, { assignees: current });
  };

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {descriptors.map((descriptor) => {
        const input = value[descriptor.stepId] ?? {};
        const picks = new Set(input.picks ?? []);
        const asks = descriptor.assignee !== null;
        return (
          <section
            key={descriptor.stepId}
            aria-label={`${w.title}: ${descriptor.templateName}`}
            className={cn(
              'flex min-w-0 flex-col gap-2',
              !(descriptor.form || descriptor.rows || descriptor.registryForm) &&
                'rounded-xl bg-muted/50 p-3',
            )}
          >
            {descriptor.form || descriptor.rows || descriptor.registryForm ? null : (
              <p className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium">
                <FileStack className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate">{`${w.title}: ${descriptor.templateName}`}</span>
              </p>
            )}
            {descriptor.registryForm ? (
              <StepRegistryForm
                registryForm={descriptor.registryForm}
                values={input.registryFields}
                disabled={disabled}
                onChange={(registryFields) => patch(descriptor.stepId, { registryFields })}
              />
            ) : descriptor.rows ? (
              <StepRowsInput
                descriptor={descriptor}
                rows={input.rows ?? []}
                disabled={disabled}
                onChange={(rows) => patch(descriptor.stepId, { rows })}
              />
            ) : descriptor.form ? (
              <StepTaskForm
                form={descriptor.form}
                task={input.task}
                assigneeRequired={descriptor.assignee === 'required'}
                disabled={disabled}
                onChange={(task) => patch(descriptor.stepId, { task })}
              />
            ) : descriptor.pickPeople ? (
              <div className="flex min-w-0 flex-col gap-2">
                <div className="flex min-w-0 items-center justify-between gap-2">
                  <span className="text-xs text-muted-foreground">{w.picks}</span>
                  <div className="w-60 max-w-[60%] min-w-0 shrink-0">
                    <PeopleField
                      selectedIds={input.picks ?? []}
                      placeholder={w.assigneeMissing}
                      ariaLabel={`${w.picks}: ${descriptor.templateName}`}
                      disabled={disabled}
                      onToggle={(userId) => {
                        const set = new Set(input.picks ?? []);
                        if (set.has(userId)) set.delete(userId);
                        else set.add(userId);
                        patch(descriptor.stepId, { picks: [...set] });
                      }}
                    />
                  </div>
                </div>
                {asks ? (
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">{w.assignee}</span>
                    <AssigneeInput
                      userId={assigneeOf(input, SINGLE_STEP_KEY, descriptor.defaultAssignee)}
                      label={w.assignee}
                      disabled={disabled}
                      onChange={(userId) => setAssignee(descriptor.stepId, SINGLE_STEP_KEY, userId)}
                    />
                  </div>
                ) : null}
              </div>
            ) : descriptor.picks ? (
              <fieldset className="flex min-w-0 flex-col gap-1">
                <legend className="mb-1 flex w-full justify-between text-xs text-muted-foreground">
                  <span>{w.picks}</span>
                  {asks ? <span>{w.assignee}</span> : null}
                </legend>
                {descriptor.picks.map((option) => {
                  const issued = option.issued !== null;
                  const checked = !issued && picks.has(option.value);
                  return (
                    <div
                      key={option.value}
                      className={cn(
                        'flex min-h-9 min-w-0 items-center gap-2 rounded-md px-1.5 text-sm',
                        issued ? 'text-muted-foreground' : 'hover:bg-muted',
                      )}
                    >
                      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                        <Checkbox
                          checked={issued || checked}
                          disabled={disabled || issued}
                          onCheckedChange={(next) => {
                            const set = new Set(picks);
                            if (next === true) set.add(option.value);
                            else set.delete(option.value);
                            patch(descriptor.stepId, { picks: [...set] });
                          }}
                        />
                        <span className="min-w-0 truncate">{option.label}</span>
                      </label>
                      {issued ? (
                        <span className="shrink-0 text-xs">
                          {option.issued?.name ? `${w.issued} · ${option.issued.name}` : w.issued}
                        </span>
                      ) : asks && checked ? (
                        <AssigneeInput
                          userId={assigneeOf(input, option.value, option.assignee)}
                          label={`${w.assignee}: ${option.label}`}
                          disabled={disabled}
                          onChange={(userId) =>
                            setAssignee(descriptor.stepId, option.value, userId)
                          }
                        />
                      ) : asks && option.assignee ? (
                        <span className="max-w-[45%] shrink-0 truncate text-xs text-muted-foreground">
                          {option.assignee.name}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </fieldset>
            ) : asks ? (
              <div className="flex min-w-0 items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">{w.assignee}</span>
                <AssigneeInput
                  userId={assigneeOf(input, SINGLE_STEP_KEY, descriptor.defaultAssignee)}
                  label={w.assignee}
                  disabled={disabled}
                  onChange={(userId) => setAssignee(descriptor.stepId, SINGLE_STEP_KEY, userId)}
                />
              </div>
            ) : null}
            {descriptor.folder && descriptor.projectId ? (
              <FolderInput
                projectId={descriptor.projectId}
                value={input.nodeId ?? null}
                onChange={(nodeId) => patch(descriptor.stepId, { nodeId })}
              />
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

/** Исполнитель одной задачи: один сотрудник; пусто — подсказка «выберите». */
function AssigneeInput({
  userId,
  label,
  disabled,
  onChange,
}: {
  userId: string | null;
  label: string;
  disabled: boolean;
  onChange: (userId: string | undefined) => void;
}) {
  const w = ui.automation.templates.window;
  return (
    <div className="w-60 max-w-[55%] min-w-0 shrink-0">
      <PeopleField
        selectedIds={userId ? [userId] : []}
        placeholder={w.assigneeMissing}
        ariaLabel={label}
        disabled={disabled}
        onToggle={(next) => onChange(next === userId ? undefined : next)}
      />
    </div>
  );
}

/** «Папка» — дерево папок проекта исходной записи (как в окне создания). */
function FolderInput({
  projectId,
  value,
  onChange,
}: {
  projectId: string;
  value: string | null;
  onChange: (nodeId: string) => void;
}) {
  const structure = useTaskCreateStructure(projectId, undefined);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="text-xs text-muted-foreground">{ui.automation.templates.window.folder}</span>
      <TaskCreateStructure structure={structure} value={value} onChange={onChange} />
    </div>
  );
}
