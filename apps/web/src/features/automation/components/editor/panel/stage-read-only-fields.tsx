import { Lock, Plus, X } from 'lucide-react';
import { useMemo } from 'react';
import type { WorkflowDraftStage } from '@nodus/contracts';
import { customFieldKey, LOCKABLE_SYSTEM_KEYS, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Popover, PopoverContent, PopoverTrigger } from '@nodus/ui/components/popover';

import { definitionsForTarget } from '../../../../../shared/custom-fields/module-target.js';
import { useCustomFieldDefinitions } from '../../../../../shared/custom-fields/queries.js';
import { PanelField } from '../../../../../shared/ui/panel/panel-kit.js';

/** Подписи системных полей задачи для списка «Только чтение на статусе» (#557). */
const SYSTEM_LABELS: Readonly<Record<(typeof LOCKABLE_SYSTEM_KEYS)[number], string>> = {
  title: ui.tasks.title,
  description: ui.tasks.description,
  deadline: ui.tasks.deadline,
  assignee: ui.tasks.assignee,
  priority: ui.tasks.fieldPriority,
  project: ui.tasks.project,
  plannedMinutes: ui.tasks.plannedTime,
  coexecutors: ui.tasks.participants,
  observers: ui.tasks.watchers,
};

/**
 * Выбор полей «только чтение» для конкретного статуса маршрута (#557, ADR-0037 п.4).
 * Пока запись находится в этом статусе, выбранные поля заблокированы от ручной правки.
 */
export function StageReadOnlyFields({
  stage,
  typeId,
  readOnly,
  onChange,
}: {
  stage: WorkflowDraftStage;
  typeId: string;
  readOnly: boolean;
  onChange: (keys: string[]) => void;
}) {
  const { data: allDefs } = useCustomFieldDefinitions('task');
  const definitions = useMemo(
    () => definitionsForTarget(allDefs, 'task', typeId),
    [allDefs, typeId],
  );
  const selected = stage.readOnlyFields ?? [];
  const selectedSet = new Set(selected);

  /** Единый список доступных полей: атрибуты типа, затем системные поля задачи. */
  const options = useMemo(() => {
    const custom = definitions
      .filter((def) => def.type !== 'counter')
      .map((def) => ({ key: customFieldKey(def.id), label: def.name }));
    const system = LOCKABLE_SYSTEM_KEYS.map((key) => ({ key, label: SYSTEM_LABELS[key] }));
    return [...custom, ...system];
  }, [definitions]);

  const labelByKey = useMemo<Map<string, string>>(
    () => new Map(options.map((o) => [o.key, o.label])),
    [options],
  );
  const available = options.filter((option) => !selectedSet.has(option.key));

  const add = (key: string) => {
    if (!selectedSet.has(key)) onChange([...selected, key]);
  };
  const remove = (key: string) => onChange(selected.filter((item) => item !== key));

  return (
    <PanelField label={ui.automation.readOnlyFields} hint={ui.automation.readOnlyFieldsHint}>
      <div className="flex flex-col gap-1.5">
        {selected.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {selected.map((key) => (
              <span
                key={key}
                className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/50 px-2 py-0.5 text-xs text-foreground"
              >
                <Lock className="size-3 shrink-0 text-muted-foreground" strokeWidth={1.75} />
                <span>{labelByKey.get(key) ?? key}</span>
                {!readOnly ? (
                  <button
                    type="button"
                    aria-label={ui.common.remove}
                    onClick={() => remove(key)}
                    className="rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <X className="size-3" strokeWidth={1.75} />
                  </button>
                ) : null}
              </span>
            ))}
          </div>
        ) : null}
        {!readOnly && available.length > 0 ? (
          <Popover>
            <PopoverTrigger asChild>
              <Button type="button" variant="outline" size="sm" className="w-fit gap-1.5">
                <Plus className="size-3.5" strokeWidth={1.75} />
                <span>{ui.common.add}</span>
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="nokey max-h-60 w-60 overflow-y-auto p-1">
              {available.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  onClick={() => add(option.key)}
                  className="flex w-full items-center gap-2 rounded-sm px-2 py-1.5 text-left text-xs text-foreground hover:bg-accent"
                >
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                </button>
              ))}
            </PopoverContent>
          </Popover>
        ) : null}
      </div>
    </PanelField>
  );
}
