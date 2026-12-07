import { ui, type TaskTemplate, type WorkflowStep } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { ArrowDown, ArrowUp, FilePlus2, Table2, Trash2 } from 'lucide-react';

import { AddRuleMenu } from '../../../../shared/conditions/condition-phrase.js';
import { PanelField, SwitchRow } from '../../../../shared/ui/panel/panel-kit.js';

/**
 * Раздел «Шаги» центрального окна действия папки (#865):
 * карточки тоном `bg-muted/50` без вложенных рамок, нумерация, порядок и
 * единое меню добавления `AddRuleMenu` снизу — 1-в-1 стиль `ElementSettingsDialog`.
 */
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

  function moveStep(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= steps.length) return;
    const next = [...steps];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved!);
    onChange(next);
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {steps.length === 0 ? (
        <p className="text-sm text-muted-foreground">{s.stepsEmptyHint}</p>
      ) : null}

      {steps.map((step, idx) => {
        const title =
          step.kind === 'create_tasks'
            ? s.stepSummaryCreateTask
            : step.kind === 'add_registry_row'
              ? s.stepSummaryRegistry
              : s.stepSummaryOther;

        return (
          <section
            key={'id' in step && step.id ? step.id : `step-${idx}`}
            className="flex min-w-0 flex-col gap-3 rounded-xl bg-muted/50 p-4"
          >
            <div className="flex h-7 items-center justify-between gap-2">
              <NodeLabel label={`${idx + 1} · ${title}`} />
              {canSetup ? (
                <div className="flex items-center gap-0.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={idx === 0}
                    aria-label={s.moveUp}
                    onClick={() => moveStep(idx, -1)}
                  >
                    <ArrowUp className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={idx === steps.length - 1}
                    aria-label={s.moveDown}
                    onClick={() => moveStep(idx, 1)}
                  >
                    <ArrowDown className="size-3.5" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="text-muted-foreground hover:text-danger"
                    aria-label={ui.automation.settings.removeRule}
                    onClick={() => onChange(steps.filter((_, i) => i !== idx))}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              ) : null}
            </div>

            {step.kind === 'create_tasks' ? (
              <>
                <PanelField label={s.stepTemplate}>
                  <Select
                    value={step.templateId}
                    disabled={!canSetup}
                    onValueChange={(templateId) => {
                      const next = [...steps];
                      next[idx] = { ...step, templateId };
                      onChange(next);
                    }}
                  >
                    <SelectTrigger className="h-8 w-full text-sm">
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
                </PanelField>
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
                <SwitchRow
                  title={s.stepTaskForm}
                  checked={Boolean(step.form)}
                  disabled={!canSetup}
                  onChange={(form) => {
                    const next = [...steps];
                    next[idx] = { ...step, ...(form ? { form: true } : { form: undefined }) };
                    onChange(next);
                  }}
                />
              </>
            ) : step.kind === 'add_registry_row' ? (
              <>
                <PanelField label={s.stepRegistry}>
                  <Select
                    value={step.registryId}
                    disabled={!canSetup}
                    onValueChange={(registryId) => {
                      const next = [...steps];
                      next[idx] = { ...step, registryId };
                      onChange(next);
                    }}
                  >
                    <SelectTrigger className="h-8 w-full text-sm">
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
                </PanelField>
                <SwitchRow
                  title={s.stepRegistryForm}
                  checked={Boolean(step.form)}
                  disabled={!canSetup}
                  onChange={(form) => {
                    const next = [...steps];
                    next[idx] = { ...step, ...(form ? { form: true } : { form: undefined }) };
                    onChange(next);
                  }}
                />
              </>
            ) : null}
          </section>
        );
      })}

      {canSetup ? (
        <div>
          <AddRuleMenu
            label={ui.automation.steps.add}
            items={[
              {
                id: 'create_tasks',
                label: s.addStepCreateTask,
                icon: FilePlus2,
                onSelect: addCreateTaskStep,
              },
              ...(registries.length > 0
                ? [
                    {
                      id: 'add_registry_row',
                      label: s.addStepAddRegistryRow,
                      icon: Table2,
                      onSelect: addRegistryRowStep,
                    },
                  ]
                : []),
            ]}
          />
        </div>
      ) : null}
    </div>
  );
}
