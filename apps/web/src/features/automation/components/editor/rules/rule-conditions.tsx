import { useState } from 'react';
import type { CustomFieldDefinition, ProcessCategory, StepCondition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';

import { useCustomFieldDefinitions } from '../../../../../shared/custom-fields/queries.js';
import { TypeFormulaControl } from '../../../../../shared/custom-fields/formula/type-formula-control.js';
import { newRecordsCondition } from '../../../model/step-model.js';
import { AddRuleMenu, PhraseRow } from '../panel/condition-phrase.js';
import { ConditionQueryRows } from '../panel/condition-query-editor.js';

/** «Если»: условия по записям или формулой, все — И. */
export function RuleConditions({
  conditions,
  category,
  typeId,
  readOnly,
  onChange,
}: {
  conditions: readonly StepCondition[];
  category: ProcessCategory;
  typeId: string;
  readOnly: boolean;
  onChange: (conditions: StepCondition[]) => void;
}) {
  const r = ui.automation.rulesUi;
  const [formulaPending, setFormulaPending] = useState(false);
  const definitions = (useCustomFieldDefinitions(category).data ?? []) as CustomFieldDefinition[];
  const set = (index: number, next: StepCondition) =>
    onChange(conditions.map((c, i) => (i === index ? next : c)));
  const remove = (index: number) => onChange(conditions.filter((_, i) => i !== index));
  return (
    <>
      {conditions.length === 0 && !formulaPending ? (
        <PhraseRow label={r.rowConditions}>
          <span className="flex h-8 items-center text-sm text-muted-foreground">
            {r.conditionsEmpty}
          </span>
        </PhraseRow>
      ) : null}
      {conditions.map((condition, index) =>
        condition.kind === 'records' ? (
          <ConditionQueryRows
            key={`records:${index}`}
            query={condition.query}
            category={category}
            typeId={typeId}
            readOnly={readOnly}
            onChange={(query) => set(index, { kind: 'records', query })}
          />
        ) : (
          <PhraseRow key={`formula:${index}`} label={r.rowConditions}>
            <TypeFormulaControl
              hostKind={category}
              targetType="bool"
              label={r.conditionFormula}
              ownDefinitions={definitions}
              value={condition.formula}
              readOnly={readOnly}
              onChange={(formula) =>
                formula ? set(index, { kind: 'formula', formula }) : remove(index)
              }
            />
          </PhraseRow>
        ),
      )}
      {formulaPending ? (
        <PhraseRow label={r.rowConditions}>
          <TypeFormulaControl
            hostKind={category}
            targetType="bool"
            label={r.conditionFormula}
            ownDefinitions={definitions}
            value={null}
            readOnly={readOnly}
            removable={false}
            onChange={(formula) => {
              setFormulaPending(false);
              if (formula) onChange([...conditions, { kind: 'formula', formula }]);
            }}
          />
        </PhraseRow>
      ) : null}
      {readOnly ? null : (
        <PhraseRow label="">
          <AddRuleMenu
            label={r.addCondition}
            items={[
              {
                id: 'records',
                label: r.conditionRecords,
                onSelect: () => onChange([...conditions, newRecordsCondition()]),
              },
              { id: 'formula', label: r.conditionFormula, onSelect: () => setFormulaPending(true) },
            ]}
          />
        </PhraseRow>
      )}
    </>
  );
}
