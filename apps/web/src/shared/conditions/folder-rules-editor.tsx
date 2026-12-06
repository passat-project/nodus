import type { ReactNode } from 'react';
import {
  CONDITION_LIMITS,
  DEFAULT_GATE_OVERRIDE,
  FOLDER_ACTION_LIMITS,
  ui,
  type ConditionQuery,
  type CustomFieldDefinition,
  type FolderActionCondition,
  type FolderActionValidator,
  type FormulaNode,
  type NodeKind,
  type ProcessType,
} from '@nodus/contracts';
import { Button } from '@nodus/ui/components/button';
import { Input } from '@nodus/ui/components/input';
import { NodeLabel } from '@nodus/ui/components/node-label';
import { ListFilter, SquareFunction, Trash2 } from 'lucide-react';

import { TypeFormulaControl } from '../custom-fields/formula/type-formula-control.js';
import { AddRuleMenu, PhraseGrid, PhraseRow } from './condition-phrase.js';
import { FolderOverrideRow } from './folder-override-row.js';
import { FolderQueryRows } from './folder-query-editor.js';

const PENDING_FORMULA: FormulaNode = { kind: 'literal', value: true };

/** Заготовка выборки записей по умолчанию для действий папки (задачи папки). */
function emptyFolderQuery(): ConditionQuery {
  return { subject: { kind: 'folder_tasks' }, where: [], quantifier: 'any' };
}

/** Общая карточка правила (условие показа или проверка) в тоне `bg-muted/50`. */
function RuleCard({
  kind,
  readOnly,
  onRemove,
  children,
}: {
  kind: string;
  readOnly: boolean;
  onRemove: () => void;
  children: ReactNode;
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
            <Trash2 className="size-3.5" />
          </Button>
        )}
      </div>
      <PhraseGrid>{children}</PhraseGrid>
    </section>
  );
}

/** Раздел «Условия показа» действия папки (скрывают кнопку, пока не выполнены). */
export function FolderConditionsSection({
  conditions,
  nodeDefinitions,
  nodeKinds,
  taskTypes,
  registries,
  readOnly,
  onChange,
}: {
  conditions: readonly FolderActionCondition[];
  nodeDefinitions: readonly CustomFieldDefinition[];
  nodeKinds: readonly NodeKind[];
  taskTypes: readonly ProcessType[];
  registries: readonly { id: string; name: string }[];
  readOnly: boolean;
  onChange: (next: FolderActionCondition[]) => void;
}) {
  const s = ui.automation.settings;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {conditions.length === 0 ? (
        <p className="text-sm text-muted-foreground">{s.showConditionsEmpty}</p>
      ) : null}

      {conditions.map((rule, index) => (
        <RuleCard
          key={`${rule.kind}:${index}`}
          kind={rule.kind === 'records' ? s.kindRecordsCondition : s.kindFormulaCondition}
          readOnly={readOnly}
          onRemove={() => onChange(conditions.filter((_, i) => i !== index))}
        >
          {rule.kind === 'records' ? (
            <FolderQueryRows
              query={rule.query}
              nodeKinds={nodeKinds}
              taskTypes={taskTypes}
              registries={registries}
              readOnly={readOnly}
              onChange={(query) =>
                onChange(conditions.map((c, i) => (i === index ? { kind: 'records', query } : c)))
              }
            />
          ) : (
            <PhraseRow label={s.rowFormula}>
              <TypeFormulaControl
                hostKind="node"
                targetType="bool"
                label={s.kindFormulaCondition}
                ownDefinitions={nodeDefinitions}
                value={rule.formula}
                readOnly={readOnly}
                removable={false}
                onChange={(formula) =>
                  formula &&
                  onChange(
                    conditions.map((c, i) => (i === index ? { kind: 'formula', formula } : c)),
                  )
                }
              />
            </PhraseRow>
          )}
        </RuleCard>
      ))}

      {!readOnly && conditions.length < FOLDER_ACTION_LIMITS.conditions ? (
        <div>
          <AddRuleMenu
            label={s.addCondition}
            items={[
              {
                id: 'records',
                label: s.addRecords,
                icon: ListFilter,
                onSelect: () =>
                  onChange([...conditions, { kind: 'records', query: emptyFolderQuery() }]),
              },
              {
                id: 'formula',
                label: s.addFormula,
                icon: SquareFunction,
                onSelect: () =>
                  onChange([...conditions, { kind: 'formula', formula: PENDING_FORMULA }]),
              },
            ]}
          />
        </div>
      ) : null}
    </div>
  );
}

/** Раздел «Проверки» действия папки (не пускают с причиной и настройкой обхода). */
export function FolderValidatorsSection({
  validators,
  nodeDefinitions,
  nodeKinds,
  taskTypes,
  registries,
  readOnly,
  onChange,
}: {
  validators: readonly FolderActionValidator[];
  nodeDefinitions: readonly CustomFieldDefinition[];
  nodeKinds: readonly NodeKind[];
  taskTypes: readonly ProcessType[];
  registries: readonly { id: string; name: string }[];
  readOnly: boolean;
  onChange: (next: FolderActionValidator[]) => void;
}) {
  const s = ui.automation.settings;
  const t = ui.automation.condition;

  function updateAt(index: number, next: FolderActionValidator) {
    onChange(validators.map((v, i) => (i === index ? next : v)));
  }

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {validators.length === 0 ? (
        <p className="text-sm text-muted-foreground">{s.customEmpty}</p>
      ) : null}

      {validators.map((rule, index) => (
        <RuleCard
          key={`${rule.kind}:${index}`}
          kind={rule.kind === 'records' ? s.kindRecordsCheck : s.kindFormulaCheck}
          readOnly={readOnly}
          onRemove={() => onChange(validators.filter((_, i) => i !== index))}
        >
          <PhraseRow label={s.rowReason}>
            <Input
              value={rule.title}
              maxLength={CONDITION_LIMITS.titleLength}
              readOnly={readOnly}
              aria-label={t.checkTitle}
              aria-invalid={!rule.title.trim() || undefined}
              placeholder={t.checkTitlePlaceholder}
              className="h-8 w-full text-sm"
              onChange={(e) => updateAt(index, { ...rule, title: e.target.value })}
            />
          </PhraseRow>

          {rule.kind === 'records' ? (
            <FolderQueryRows
              query={rule.query}
              nodeKinds={nodeKinds}
              taskTypes={taskTypes}
              registries={registries}
              readOnly={readOnly}
              onChange={(query) => updateAt(index, { ...rule, query })}
            />
          ) : (
            <PhraseRow label={s.rowFormula}>
              <TypeFormulaControl
                hostKind="node"
                targetType="bool"
                label={s.kindFormulaCheck}
                ownDefinitions={nodeDefinitions}
                value={rule.formula}
                readOnly={readOnly}
                removable={false}
                onChange={(formula) => formula && updateAt(index, { ...rule, formula })}
              />
            </PhraseRow>
          )}

          <FolderOverrideRow
            policy={rule.override ?? DEFAULT_GATE_OVERRIDE}
            readOnly={readOnly}
            onChange={(patch) =>
              updateAt(index, {
                ...rule,
                override: { ...(rule.override ?? DEFAULT_GATE_OVERRIDE), ...patch },
              })
            }
          />
        </RuleCard>
      ))}

      {!readOnly && validators.length < FOLDER_ACTION_LIMITS.validators ? (
        <div>
          <AddRuleMenu
            label={s.addCheck}
            items={[
              {
                id: 'records',
                label: s.addRecords,
                icon: ListFilter,
                onSelect: () =>
                  onChange([
                    ...validators,
                    {
                      kind: 'records',
                      title: '',
                      query: emptyFolderQuery(),
                      override: { ...DEFAULT_GATE_OVERRIDE, extraUserIds: [] },
                    },
                  ]),
              },
              {
                id: 'formula',
                label: s.addFormula,
                icon: SquareFunction,
                onSelect: () =>
                  onChange([
                    ...validators,
                    {
                      kind: 'formula',
                      title: '',
                      formula: PENDING_FORMULA,
                      override: { ...DEFAULT_GATE_OVERRIDE, extraUserIds: [] },
                    },
                  ]),
              },
            ]}
          />
        </div>
      ) : null}
    </div>
  );
}
