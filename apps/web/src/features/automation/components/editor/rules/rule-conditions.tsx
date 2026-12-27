import { useState } from 'react';
import type { CustomFieldDefinition, ProcessCategory, StepCondition } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Trash2 } from 'lucide-react';

import { useCustomFieldDefinitions } from '../../../../../shared/custom-fields/queries.js';
import { TypeFormulaControl } from '../../../../../shared/custom-fields/formula/type-formula-control.js';
import { newRecordsCondition } from '../../../model/step-model.js';
import { AddRuleMenu, PhraseGrid, PhraseRow } from '../panel/condition-phrase.js';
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
          <section
            key={`records:${index}`}
            aria-label={r.conditionRecords}
            className="col-span-2 flex min-w-0 flex-col gap-3 rounded-xl bg-muted/50 p-4"
          >
            <div className="flex h-7 items-center justify-between gap-2">
              <NodeLabel label={r.conditionRecords} />
              {readOnly ? null : (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground hover:text-danger"
                  aria-label={ui.automation.settings.removeRule}
                  title={ui.automation.settings.removeRule}
                  onClick={() => remove(index)}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              )}
            </div>
            <PhraseGrid>
              <ConditionQueryRows
                query={condition.query}
                category={category}
                typeId={typeId}
                readOnly={readOnly}
                onChange={(query) => set(index, { kind: 'records', query })}
              />
            </PhraseGrid>
          </section>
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
