import { useState } from 'react';
import type {
  CatalogStep,
  CustomFieldDefinition,
  ProcessCategory,
  ProcessType,
  StepCondition,
  WorkflowNestedStep,
} from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';
import { cn } from '@nodus/ui/lib/utils';
import { ChevronDown, Trash2 } from 'lucide-react';

import { useCustomFieldDefinitions } from '../../../../../shared/custom-fields/queries.js';
import { TypeFormulaControl } from '../../../../../shared/custom-fields/formula/type-formula-control.js';
import { newRecordsCondition } from '../../../model/step-model.js';
import type { StepPhraseLookups } from '../../../model/step-phrases.js';
import { stepPhrase } from '../../../model/step-phrases.js';
import { PhraseGrid, PhraseRow } from './condition-phrase.js';
import { ConditionQueryRows } from './condition-query-editor.js';
import { StepBody } from './step-body.js';
import { ReorderButtons } from './reorder-buttons.js';

export interface StepCardProps<S extends CatalogStep | WorkflowNestedStep> {
  step: S;
  /** «3» или «2.1» — номер в списке. */
  number: string;
  index: number;
  count: number;
  category: ProcessCategory;
  typeId: string;
  types: readonly ProcessType[];
  lookups: StepPhraseLookups;
  readOnly: boolean;
  defaultOpen?: boolean;
  onChange: (step: S) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
}

/**
 * Карточка шага (#634): свёрнутая — номер и фраза «что сделает» с условием
 * (это и есть предпросмотр), развёрнутая — фраза-конструктор: «Если →
 * Какие записи → …». Ступень тона без рамки, как карточки проверок (#1076).
 */
export function StepCard<S extends CatalogStep | WorkflowNestedStep>(props: StepCardProps<S>) {
  const { step, number, index, count, lookups, readOnly, onMove, onRemove } = props;
  const s = ui.automation.steps;
  const [open, setOpen] = useState(props.defaultOpen ?? false);
  return (
    <section
      aria-label={`${s.stepNumber} ${number}`}
      className="group flex min-w-0 flex-col rounded-xl bg-muted/50"
    >
      <div className="flex min-h-11 min-w-0 items-center gap-2 py-1.5 pr-2 pl-2">
        {readOnly ? null : <ReorderButtons index={index} count={count} onMove={onMove} />}
        <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-background text-xs font-medium text-muted-foreground tabular-nums">
          {number}
        </span>
        <button
          type="button"
          aria-expanded={open}
          className="flex min-w-0 flex-1 flex-col items-start gap-0.5 rounded-md px-1 py-1 text-left outline-none focus-visible:ring-1 focus-visible:ring-ring/40"
          onClick={() => setOpen(!open)}
        >
          <span className="text-[13px] font-medium">{s.kinds[step.kind]}</span>
          <span className="w-full min-w-0 text-xs break-words text-muted-foreground">
            {stepPhrase(step, lookups)}
          </span>
        </button>
        <ChevronDown
          aria-hidden
          className={cn(
            'size-4 shrink-0 text-muted-foreground transition-transform',
            open && 'rotate-180',
          )}
        />
        {readOnly ? null : (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground hover:text-danger"
            aria-label={s.remove}
            title={s.remove}
            onClick={onRemove}
          >
            <Trash2 />
          </Button>
        )}
      </div>
      {open ? (
        <div className="flex min-w-0 flex-col gap-3 px-4 pt-1 pb-4">
          <PhraseGrid>
            <StepConditionRow {...props} />
            <StepBody {...props} />
          </PhraseGrid>
        </div>
      ) : null}
    </section>
  );
}

/** «Если»: всегда / условие по записям / формула. Не выполнено — шаг
 *  пропускается, остальные выполняются. */
function StepConditionRow<S extends CatalogStep | WorkflowNestedStep>({
  step,
  category,
  typeId,
  readOnly,
  onChange,
}: StepCardProps<S>) {
  const s = ui.automation.steps;
  const [formulaPending, setFormulaPending] = useState(false);
  const definitions = (useCustomFieldDefinitions(category).data ?? []) as CustomFieldDefinition[];
  const condition = step.condition;
  const mode = condition?.kind ?? (formulaPending ? 'formula' : 'always');
  const set = (next: StepCondition | null) => onChange({ ...step, condition: next });
  return (
    <>
      <PhraseRow label={s.rowCondition}>
        <Select
          value={mode}
          disabled={readOnly}
          onValueChange={(next) => {
            setFormulaPending(next === 'formula');
            if (next === 'always') set(null);
            else if (next === 'records') set(newRecordsCondition());
            else if (condition) set(null);
          }}
        >
          <SelectTrigger className="w-64 min-w-0" aria-label={s.rowCondition}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            <SelectItem value="always">{s.conditionAlways}</SelectItem>
            <SelectItem value="records">{s.conditionRecords}</SelectItem>
            <SelectItem value="formula">{s.conditionFormula}</SelectItem>
          </SelectContent>
        </Select>
        {mode === 'formula' ? (
          <TypeFormulaControl
            hostKind={category}
            targetType="bool"
            label={s.conditionFormula}
            ownDefinitions={definitions}
            value={condition?.kind === 'formula' ? condition.formula : null}
            readOnly={readOnly}
            removable={false}
            onChange={(formula) => formula && set({ kind: 'formula', formula })}
          />
        ) : null}
        {mode !== 'always' ? (
          <span className="text-xs text-muted-foreground">{s.conditionHint}</span>
        ) : null}
      </PhraseRow>
      {condition?.kind === 'records' ? (
        <ConditionQueryRows
          query={condition.query}
          category={category}
          typeId={typeId}
          readOnly={readOnly}
          onChange={(query) => set({ kind: 'records', query })}
        />
      ) : null}
    </>
  );
}
