import { ui, type TaskTemplate, type WorkflowStep } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { Plus, Trash2 } from 'lucide-react';

import { SwitchRow } from '../../../../shared/ui/panel/panel-kit.js';

/** Секция шагов действия папки (создать задачу в папке, добавить строку реестра). */
export function NodeKindActionStepsSection({
  steps,
  canSetup,
  templates,
  registries,
  onChange,
}: {
  steps: readonly WorkflowStep[];
  canSetup: boolean;
  templates: readonly TaskTemplate[];
  registries: readonly { id: string; name: string }[];
  onChange: (next: WorkflowStep[]) => void;
}) {
  const s = ui.nodeKinds.actions;

  function addCreateTaskStep() {
    const step: WorkflowStep = {
      id: crypto.randomUUID(),
      kind: 'create_tasks',
      condition: null,
      templateId: templates[0]?.id ?? '',
      mode: { kind: 'single' },
      place: { kind: 'same_folder' },
      untilClosed: true,
    };
    onChange([...steps, step]);
  }

  function addRegistryRowStep() {
    const step: WorkflowStep = {
      id: crypto.randomUUID(),
      kind: 'add_registry_row',
      condition: null,
      registryId: registries[0]?.id ?? '',
      writes: [],
    };
    onChange([...steps, step]);
  }

  return (
    <section className="flex flex-col gap-2 border-t border-border pt-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-muted-foreground">{s.fieldSteps}</span>
        {canSetup ? (
          <div className="flex flex-wrap items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={addCreateTaskStep}
            >
              <Plus className="size-3" />
              {s.addStepCreateTask}
            </Button>
            {registries.length > 0 ? (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 px-2 text-xs"
                onClick={addRegistryRowStep}
              >
                <Plus className="size-3" />
                {s.addStepAddRegistryRow}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {steps.map((step, idx) => (
        <div
          key={'id' in step && step.id ? step.id : `step-${idx}`}
          className="flex flex-col gap-2 rounded-lg border border-border bg-background p-2.5"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">
              {step.kind === 'create_tasks'
                ? s.stepSummaryCreateTask
                : step.kind === 'add_registry_row'
                  ? s.stepSummaryRegistry
                  : s.stepSummaryOther}
            </span>
            {canSetup ? (
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={() => onChange(steps.filter((_, i) => i !== idx))}
              >
                <Trash2 className="size-3.5 text-muted-foreground" />
              </Button>
            ) : null}
          </div>

          {step.kind === 'create_tasks' ? (
            <>
              <Select
                value={step.templateId}
                disabled={!canSetup}
                onValueChange={(templateId) => {
                  const next = [...steps];
                  next[idx] = { ...step, templateId };
                  onChange(next);
                }}
              >
                <SelectTrigger className="h-7 w-full text-xs">
                  <SelectValue placeholder={s.stepTemplatePlaceholder} />
                </SelectTrigger>
                <SelectContent position="popper">
                  {templates.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <SwitchRow
                title={s.stepUntilClosed}
                checked={step.untilClosed}
                disabled={!canSetup}
                onChange={(untilClosed) => {
                  const next = [...steps];
                  next[idx] = { ...step, untilClosed };
                  onChange(next);
                }}
              />
            </>
          ) : step.kind === 'add_registry_row' ? (
            <Select
              value={step.registryId}
              disabled={!canSetup}
              onValueChange={(registryId) => {
                const next = [...steps];
                next[idx] = { ...step, registryId };
                onChange(next);
              }}
            >
              <SelectTrigger className="h-7 w-full text-xs">
                <SelectValue placeholder={s.stepRegistry} />
              </SelectTrigger>
              <SelectContent position="popper">
                {registries.map((r) => (
                  <SelectItem key={r.id} value={r.id}>
                    {r.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
        </div>
      ))}
    </section>
  );
}
