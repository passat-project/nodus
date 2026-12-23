import type { ProcessCategory } from '@nodus/contracts';
import { CONDITION_LIMITS, ui } from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { Trash2 } from 'lucide-react';

import { useCustomFieldDefinitions } from '../../../../../shared/custom-fields/queries.js';
import { TypeFormulaControl } from '../../../../../shared/custom-fields/formula/type-formula-control.js';
import {
  withOverridePolicy,
  type CheckValidator,
  type ConditionRule,
} from '../../../model/condition-rules.js';
import { OverrideEditor } from './condition-override-editor.js';
import { PhraseGrid, PhraseRow } from './condition-phrase.js';
import { ConditionQueryRows } from './condition-query-editor.js';

/** Общие пропсы карточки правила (условие или проверка). */
interface CardProps {
  category: ProcessCategory;
  /** Тип маршрута: поле-ссылка и атрибуты — из привязанных к нему. */
  typeId?: string;
  readOnly: boolean;
}

/** Карточка правила (#1076): ступень тона без рамки (структура — тоном, не
 *  линиями), шапка — вид правила и удаление, тело — фраза конструктора. */
function RuleCard({
  kind,
  readOnly,
  onRemove,
  children,
}: {
  kind: string;
  readOnly: boolean;
  onRemove: () => void;
  children: React.ReactNode;
}) {
  return (
    <section aria-label={kind} className="flex min-w-0 flex-col gap-3 rounded-xl bg-muted/50 p-4">
      <div className="flex h-7 items-center justify-between gap-2">
        <NodeLabel label={kind} />
        {readOnly ? null : (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground hover:text-danger"
            aria-label={ui.automation.settings.removeRule}
            title={ui.automation.settings.removeRule}
            onClick={onRemove}
          >
            <Trash2 />
          </Button>
        )}
      </div>
      <PhraseGrid>{children}</PhraseGrid>
    </section>
  );
}

/** Условие (прячет кнопку): выборка или формула, без подписи и обхода. */
export function ConditionCard({
  rule,
  category,
  typeId,
  readOnly,
  onChange,
  onRemove,
}: CardProps & {
  rule: ConditionRule;
  onChange: (rule: ConditionRule) => void;
  onRemove: () => void;
}) {
  const s = ui.automation.settings;
  const { data: definitions = [] } = useCustomFieldDefinitions(category);
  return (
    <RuleCard
      kind={rule.kind === 'records' ? s.kindRecordsCondition : s.kindFormulaCondition}
      readOnly={readOnly}
      onRemove={onRemove}
    >
      {rule.kind === 'records' ? (
        <ConditionQueryRows
          query={rule.query}
          category={category}
          typeId={typeId}
          readOnly={readOnly}
          onChange={(query) => onChange({ ...rule, query })}
        />
      ) : (
        <PhraseRow label={s.rowFormula}>
          <TypeFormulaControl
            hostKind={category}
            targetType="bool"
            label={s.kindFormulaCondition}
            ownDefinitions={definitions}
            value={rule.formula}
            readOnly={readOnly}
            allowCurrentUser
            removable={false}
            onChange={(formula) => formula && onChange({ kind: 'formula', formula })}
          />
        </PhraseRow>
      )}
    </RuleCard>
  );
}

/** Проверка (не пускает): причина для сотрудника + выборка/формула + обход. */
export function CheckCard({
  rule,
  category,
  typeId,
  readOnly,
  onChange,
  onRemove,
}: CardProps & {
  rule: CheckValidator;
  onChange: (rule: CheckValidator) => void;
  onRemove: () => void;
}) {
  const t = ui.automation.condition;
  const s = ui.automation.settings;
  const { data: definitions = [] } = useCustomFieldDefinitions(category);
  const titleEmpty = !rule.title.trim();
  return (
    <RuleCard
      kind={rule.kind === 'records' ? s.kindRecordsCheck : s.kindFormulaCheck}
      readOnly={readOnly}
      onRemove={onRemove}
    >
      <PhraseRow label={s.rowReason}>
        <Input
          value={rule.title}
          maxLength={CONDITION_LIMITS.titleLength}
          readOnly={readOnly}
          aria-label={t.checkTitle}
          aria-invalid={titleEmpty}
          title={t.checkTitleHint}
          placeholder={t.checkTitlePlaceholder}
          className="w-full"
          onChange={(event) => onChange({ ...rule, title: event.target.value } as CheckValidator)}
        />
      </PhraseRow>
      {rule.kind === 'records' ? (
        <ConditionQueryRows
          query={rule.query}
          category={category}
          typeId={typeId}
          readOnly={readOnly}
          onChange={(query) => onChange({ ...rule, query })}
        />
      ) : (
        <PhraseRow label={s.rowFormula}>
          <TypeFormulaControl
            hostKind={category}
            targetType="bool"
            label={s.kindFormulaCheck}
            ownDefinitions={definitions}
            value={rule.formula}
            readOnly={readOnly}
            allowCurrentUser
            removable={false}
            onChange={(formula) =>
              onChange({ ...rule, formula: formula ?? rule.formula } as CheckValidator)
            }
          />
        </PhraseRow>
      )}
      <OverrideEditor
        policy={rule.override}
        readOnly={readOnly}
        onChange={(override) => onChange(withOverridePolicy(rule, override))}
      />
    </RuleCard>
  );
}
