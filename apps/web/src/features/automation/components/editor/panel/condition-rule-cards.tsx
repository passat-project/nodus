import type { FormulaNode, ProcessCategory } from '@nodus/contracts';
import { ui } from '@nodus/contracts';
import { SquareFunction, ListFilter } from 'lucide-react';

import {
  addCondition,
  addValidator,
  emptyConditionQuery,
  newFormulaValidator,
  newRecordsValidator,
  removeConditionAt,
  removeValidatorAt,
  updateConditionAt,
  updateValidatorAt,
} from '../../../model/condition-rules.js';
import type { Rules } from '../../../model/transition-rules.js';
import { CheckCard, ConditionCard } from './condition-rule-card.js';
import { AddRuleMenu } from './condition-phrase.js';

/** Черновая формула по умолчанию: константа «истина» — заменяется
 *  настоящей формулой в карточке (редактор формул — тот же, что у слотов). */
const PENDING_FORMULA: FormulaNode = { kind: 'literal', value: true };

interface ListProps {
  rules: Rules;
  category: ProcessCategory;
  typeId?: string;
  readOnly: boolean;
  patch: (rules: Rules) => void;
}

/** Условия показа (#635; окно настроек — #1076): условия по записям и
 *  формулы, которые ПРЯЧУТ кнопку, пока не выполнены. */
export function ShowConditionsList({ rules, category, typeId, readOnly, patch }: ListProps) {
  const s = ui.automation.settings;
  const conditions = rules.conditions.flatMap((c) =>
    c.kind === 'records' || c.kind === 'formula' ? [c] : [],
  );
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {conditions.length === 0 ? (
        <p className="text-sm text-muted-foreground">{s.showConditionsEmpty}</p>
      ) : null}
      {conditions.map((rule, index) => (
        <ConditionCard
          key={`${rule.kind}:${index}`}
          rule={rule}
          category={category}
          typeId={typeId}
          readOnly={readOnly}
          onChange={(next) => patch(updateConditionAt(rules, index, next))}
          onRemove={() => patch(removeConditionAt(rules, index))}
        />
      ))}
      {readOnly ? null : (
        <AddRuleMenu
          label={s.addCondition}
          items={[
            {
              id: 'records',
              label: s.addRecords,
              icon: ListFilter,
              onSelect: () =>
                patch(addCondition(rules, { kind: 'records', query: emptyConditionQuery() })),
            },
            {
              id: 'formula',
              label: s.addFormula,
              icon: SquareFunction,
              onSelect: () =>
                patch(addCondition(rules, { kind: 'formula', formula: PENDING_FORMULA })),
            },
          ]}
        />
      )}
    </div>
  );
}

/** Свои проверки (#635): по записям или формулой — кнопка видна, но не
 *  пускает и называет причину (подпись настройщика). Шесть прежних проверок —
 *  «Готовые проверки» раздела, не здесь. */
export function ChecksList({ rules, category, typeId, readOnly, patch }: ListProps) {
  const s = ui.automation.settings;
  const validators = rules.validators.flatMap((v) =>
    v.kind === 'records' || v.kind === 'formula' ? [v] : [],
  );
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {validators.length === 0 ? (
        <p className="text-sm text-muted-foreground">{s.customEmpty}</p>
      ) : null}
      {validators.map((rule, index) => (
        <CheckCard
          key={`${rule.kind}:${index}`}
          rule={rule}
          category={category}
          typeId={typeId}
          readOnly={readOnly}
          onChange={(next) => patch(updateValidatorAt(rules, index, next))}
          onRemove={() => patch(removeValidatorAt(rules, index))}
        />
      ))}
      {readOnly ? null : (
        <AddRuleMenu
          label={s.addCheck}
          items={[
            {
              id: 'records',
              label: s.addRecords,
              icon: ListFilter,
              onSelect: () => patch(addValidator(rules, newRecordsValidator())),
            },
            {
              id: 'formula',
              label: s.addFormula,
              icon: SquareFunction,
              onSelect: () => patch(addValidator(rules, newFormulaValidator(PENDING_FORMULA))),
            },
          ]}
        />
      )}
    </div>
  );
}
