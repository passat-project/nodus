import type { StepInputDescriptor } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Checkbox } from '@nodus/ui/components/checkbox';
import { cn } from '@nodus/ui/lib/utils';
import { FileStack } from 'lucide-react';

import { TaskCreateStructure, useTaskCreateStructure } from '../../tasks/task-create-structure.js';
import { PeopleField } from '../../ui/people-field.js';

/** Ввод окна по шагу: `TransitionFormInput.steps[stepId]`. */
export interface StepInputValue {
  picks?: string[];
  assigneeId?: string;
  nodeId?: string;
}
export type StepInputsValue = Readonly<Record<string, StepInputValue>>;

/** Заполнено ли всё, что спрашивает окно (иначе «Применить» недоступна). */
export function stepInputsComplete(
  descriptors: readonly StepInputDescriptor[],
  value: StepInputsValue,
): boolean {
  return descriptors.every((descriptor) => {
    const input = value[descriptor.stepId];
    if (descriptor.picks && (input?.picks?.length ?? 0) === 0) return false;
    if (descriptor.assignee && !input?.assigneeId) return false;
    if (descriptor.folder && !input?.nodeId) return false;
    return true;
  });
}

/**
 * Окно дозаполнения (#436): «Следующая задача: <шаблон>» — галочки «Кому
 * выдать» (выданное и незакрытое — отмечено «уже выдано» и недоступно),
 * исполнитель, если шаблон его спрашивает. Блок на шаг, в порядке шагов.
 * Папку «из окна» выбирают тем же деревом, что в окне создания задачи.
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

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {descriptors.map((descriptor) => {
        const input = value[descriptor.stepId] ?? {};
        const picks = new Set(input.picks ?? []);
        return (
          <section
            key={descriptor.stepId}
            aria-label={`${w.title}: ${descriptor.templateName}`}
            className="flex min-w-0 flex-col gap-2 rounded-xl bg-muted/50 p-3"
          >
            <p className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium">
              <FileStack className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="truncate">{`${w.title}: ${descriptor.templateName}`}</span>
            </p>
            {descriptor.picks ? (
              <fieldset className="flex min-w-0 flex-col gap-1">
                <legend className="mb-1 text-xs text-muted-foreground">{w.picks}</legend>
                {descriptor.picks.map((option) => {
                  const issued = option.issued !== null;
                  return (
                    <label
                      key={option.value}
                      className={cn(
                        'flex min-h-8 min-w-0 items-center gap-2 rounded-md px-1.5 text-sm',
                        issued ? 'text-muted-foreground' : 'cursor-pointer hover:bg-muted',
                      )}
                    >
                      <Checkbox
                        checked={issued || picks.has(option.value)}
                        disabled={disabled || issued}
                        onCheckedChange={(checked) => {
                          const next = new Set(picks);
                          if (checked === true) next.add(option.value);
                          else next.delete(option.value);
                          patch(descriptor.stepId, { picks: [...next] });
                        }}
                      />
                      <span className="min-w-0 truncate">{option.label}</span>
                      {issued ? (
                        <span className="ml-auto shrink-0 text-xs">
                          {option.issued?.name ? `${w.issued} · ${option.issued.name}` : w.issued}
                        </span>
                      ) : null}
                    </label>
                  );
                })}
              </fieldset>
            ) : null}
            {descriptor.assignee ? (
              <div className="flex min-w-0 flex-col gap-1">
                <span className="text-xs text-muted-foreground">{w.assignee}</span>
                <PeopleField
                  selectedIds={input.assigneeId ? [input.assigneeId] : []}
                  placeholder={w.assignee}
                  ariaLabel={w.assignee}
                  disabled={disabled}
                  onToggle={(userId) =>
                    patch(descriptor.stepId, {
                      assigneeId: input.assigneeId === userId ? undefined : userId,
                    })
                  }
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
