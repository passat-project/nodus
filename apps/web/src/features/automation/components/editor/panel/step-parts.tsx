import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type {
  CustomFieldDefinition,
  ProcessCategory,
  ProcessType,
  StageOutcome,
  StepText,
  StepTransitionTarget,
} from '@nodus/contracts';
import { STEP_LIMITS, ui } from '@nodus/contracts';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { Textarea } from '@nodus/ui/components/textarea';

import { useCustomFieldDefinitions } from '../../../../../shared/custom-fields/queries.js';
import { TypeFormulaControl } from '../../../../../shared/custom-fields/formula/type-formula-control.js';
import { ModeChoices } from '../../../../../shared/ui/panel/panel-kit.js';
import { workflowDetailOptions } from '../../../../../shared/workflow/workflow-api.js';
import { outcomeLabel } from '../../../model/step-phrases.js';

/** Текст уведомления или сообщения шага: готовый текст или формула. */
export function StepTextEditor({
  value,
  category,
  readOnly,
  onChange,
}: {
  value: StepText;
  category: ProcessCategory;
  readOnly: boolean;
  onChange: (text: StepText) => void;
}) {
  const s = ui.automation.steps;
  const [formulaMode, setFormulaMode] = useState(value.kind === 'formula');
  const definitions = (useCustomFieldDefinitions(category).data ?? []) as CustomFieldDefinition[];
  const mode = value.kind === 'formula' || formulaMode ? 'formula' : 'text';
  return (
    <div className="flex w-full min-w-0 flex-col gap-2">
      <ModeChoices<'text' | 'formula'>
        value={mode}
        disabled={readOnly}
        ariaLabel={s.rowText}
        options={[
          { value: 'text', label: s.textModes.text, hint: s.textModeHints.text },
          { value: 'formula', label: s.textModes.formula, hint: s.textModeHints.formula },
        ]}
        onChange={(next) => {
          setFormulaMode(next === 'formula');
          if (next === 'text' && value.kind !== 'text') onChange({ kind: 'text', text: '' });
        }}
      />
      {mode === 'text' ? (
        <Textarea
          value={value.kind === 'text' ? value.text : ''}
          disabled={readOnly}
          maxLength={STEP_LIMITS.text}
          rows={3}
          placeholder={s.textPlaceholder}
          aria-label={s.rowText}
          className="min-h-20 w-full resize-y text-sm"
          onChange={(event) => onChange({ kind: 'text', text: event.target.value })}
        />
      ) : (
        <TypeFormulaControl
          hostKind={category}
          targetType="text"
          label={s.rowText}
          ownDefinitions={definitions}
          value={value.kind === 'formula' ? value.formula : null}
          readOnly={readOnly}
          allowRelated
          removable={false}
          onChange={(formula) => formula && onChange({ kind: 'formula', formula })}
        />
      )}
    </div>
  );
}

const OUTCOMES: readonly StageOutcome[] = ['success', 'cancelled', 'rejected'];

/**
 * «Куда» шага перевода: нажать кнопку маршрута выбранного типа (записи других
 * типов шаг не трогает) или завершить с итогом — любая кнопка в итоговый
 * статус с этим итогом, для записей разных типов.
 */
export function StepTransitionTargetEditor({
  value,
  types,
  readOnly,
  onChange,
}: {
  value: StepTransitionTarget;
  types: readonly ProcessType[];
  readOnly: boolean;
  onChange: (to: StepTransitionTarget) => void;
}) {
  const s = ui.automation.steps;
  const typeId = value.kind === 'button' ? value.typeId : null;
  const workflowId = types.find((type) => type.id === typeId)?.workflowId ?? null;
  const detail = useQuery({
    ...workflowDetailOptions(workflowId ?? ''),
    enabled: workflowId !== null,
  });
  const buttons = detail.data?.document.transitions ?? [];
  const stageName = (id: string | null) =>
    id === null
      ? ui.automation.anyStatus
      : (detail.data?.document.stages.find((stage) => stage.id === id)?.name ?? '…');

  return (
    <div className="flex w-full min-w-0 flex-col gap-2">
      <ModeChoices<'button' | 'outcome'>
        value={value.kind}
        disabled={readOnly}
        ariaLabel={s.rowTo}
        options={[
          { value: 'outcome', label: s.toModes.outcome, hint: s.toModeHints.outcome },
          { value: 'button', label: s.toModes.button, hint: s.toModeHints.button },
        ]}
        onChange={(kind) => {
          if (kind === value.kind) return;
          onChange(
            kind === 'outcome'
              ? { kind: 'outcome', outcome: 'success' }
              : {
                  kind: 'button',
                  typeId: types[0]?.id ?? '',
                  transitionId: '',
                },
          );
        }}
      />
      {value.kind === 'outcome' ? (
        <Select
          value={value.outcome}
          disabled={readOnly}
          onValueChange={(outcome) =>
            onChange({ kind: 'outcome', outcome: outcome as StageOutcome })
          }
        >
          <SelectTrigger className="w-56 min-w-0" aria-label={s.rowOutcome}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            {OUTCOMES.map((outcome) => (
              <SelectItem key={outcome} value={outcome}>
                {outcomeLabel(outcome)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <div className="flex min-w-0 flex-wrap gap-2">
          <Select
            value={value.typeId || undefined}
            disabled={readOnly}
            onValueChange={(next) => onChange({ kind: 'button', typeId: next, transitionId: '' })}
          >
            <SelectTrigger className="w-56 min-w-0" aria-label={s.rowType}>
              <SelectValue placeholder={s.typePlaceholder} />
            </SelectTrigger>
            <SelectContent position="popper" className="nokey">
              {types.map((type) => (
                <SelectItem key={type.id} value={type.id}>
                  {type.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={value.transitionId || undefined}
            disabled={readOnly || buttons.length === 0}
            onValueChange={(transitionId) => onChange({ ...value, transitionId })}
          >
            <SelectTrigger className="w-72 min-w-0" aria-label={s.rowButton}>
              <SelectValue
                placeholder={
                  buttons.length === 0 && workflowId ? s.buttonNone : s.buttonPlaceholder
                }
              />
            </SelectTrigger>
            <SelectContent position="popper" className="nokey">
              {buttons.map((button) => (
                <SelectItem key={button.id} value={button.id}>
                  {`${button.name} · ${stageName(button.fromStageId)} → ${stageName(button.toStageId)}`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
    </div>
  );
}
