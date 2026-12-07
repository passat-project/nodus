import type {
  CatalogStep,
  CustomFieldDefinition,
  ProcessCategory,
  WorkflowNestedStep,
} from '@nodus/contracts';
import { STEP_LIMITS, WORKFLOW_STEPS_BY_CATEGORY, customFieldIdOfKey, ui } from '@nodus/contracts';

import { useCustomFieldDefinitions } from '../../../../../shared/custom-fields/queries.js';
import { NESTED_STEP_KINDS, newNestedStep } from '../../../model/step-model.js';
import { AddRuleMenu } from './condition-phrase.js';
import { StepCard, type StepCardProps } from './step-card.js';

type ForEach = Extract<CatalogStep, { kind: 'for_each' }>;

/** Хозяин вложенного шага — запись выборки (как проверка публикации): поле-
 *  ссылка на письмо/проект или субъект «Сам проект» задают категорию, остальное — задачи. */
function nestedCategory(
  step: ForEach,
  definitions: readonly CustomFieldDefinition[],
): ProcessCategory {
  const subject = step.target.subject;
  if (subject.kind === 'project') return 'project';
  if (subject.kind !== 'ref_field') return 'task';
  const id = customFieldIdOfKey(subject.field);
  const definition = id !== null ? definitions.find((d) => d.id === id) : undefined;
  if (definition?.type === 'letter') return 'letter';
  if (definition?.type === 'project') return 'project';
  return 'task';
}

/** Вложенные шаги «для каждой записи» (#634): та же карточка шага, хозяин
 *  вложенного шага — очередная запись выборки. */
export function NestedSteps(
  props: Omit<StepCardProps<CatalogStep | WorkflowNestedStep>, 'step' | 'onChange'> & {
    step: ForEach;
    onChange: (step: ForEach) => void;
  },
) {
  const { step, readOnly, onChange } = props;
  const s = ui.automation.steps;
  const definitions = useCustomFieldDefinitions().data ?? [];
  const category = nestedCategory(step, definitions);
  // Меню вложенного шага — словарь категории записи цикла: у письма нет ни
  // участников-ролей задачи, ни связей (как проверка публикации).
  const allowed = WORKFLOW_STEPS_BY_CATEGORY[category] as readonly string[];
  const kinds = NESTED_STEP_KINDS.filter((kind) => allowed.includes(kind));
  const setSteps = (steps: WorkflowNestedStep[]) => onChange({ ...step, steps });
  return (
    <div className="flex w-full min-w-0 flex-col gap-2">
      <span className="text-xs text-muted-foreground">{s.nestedHint}</span>
      {step.steps.length === 0 ? (
        <span className="text-sm text-muted-foreground">{s.nestedEmpty}</span>
      ) : null}
      {step.steps.map((child, index) => (
        <div key={child.id ?? `${child.kind}:${index}`} className="rounded-xl bg-background/60">
          <StepCard<WorkflowNestedStep>
            {...props}
            step={child}
            category={category}
            number={`${props.number}.${index + 1}`}
            index={index}
            count={step.steps.length}
            onChange={(next) =>
              setSteps(step.steps.map((current, i) => (i === index ? next : current)))
            }
            onMove={(to) => {
              if (to < 0 || to >= step.steps.length) return;
              const next = [...step.steps];
              const [moved] = next.splice(index, 1);
              next.splice(to, 0, moved!);
              setSteps(next);
            }}
            onRemove={() => setSteps(step.steps.filter((_, i) => i !== index))}
          />
        </div>
      ))}
      {readOnly || step.steps.length >= STEP_LIMITS.nested ? null : (
        <AddRuleMenu
          label={s.addNested}
          items={kinds.map((kind) => ({
            id: kind,
            label: s.kinds[kind],
            title: s.kindHints[kind],
            onSelect: () => setSteps([...step.steps, newNestedStep(kind, category)]),
          }))}
        />
      )}
    </div>
  );
}
