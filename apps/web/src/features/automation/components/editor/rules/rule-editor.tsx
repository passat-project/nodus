import { useState } from 'react';
import type {
  CatalogStep,
  CatalogStepKind,
  ProcessCategory,
  WorkflowDraftDocument,
  WorkflowRule,
} from '@nodus/contracts';
import { STEP_LIMITS, WORKFLOW_STEPS_BY_CATEGORY, isCatalogStep, ui } from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';

import { PanelField, SwitchRow } from '../../../../../shared/ui/panel/panel-kit.js';
import { PeopleField } from '../../../../../shared/ui/people-field.js';
import { newCatalogStep } from '../../../model/step-model.js';
import { AddRuleMenu, PhraseGrid, PhraseRow } from '../panel/condition-phrase.js';
import { StepCard } from '../panel/step-card.js';
import { useStepLookups } from '../panel/use-step-lookups.js';
import { RuleConditions } from './rule-conditions.js';
import { RuleEventEditor } from './rule-event-editor.js';

const STEP_KINDS: readonly CatalogStepKind[] = [
  'set_fields',
  'set_participants',
  'link_records',
  'transition',
  'for_each',
  'notify',
  'post_message',
  'create_tasks',
  'add_registry_row',
  'update_registry_row',
  'delete_registry_row',
];

/**
 * Настройка правила (#448): фраза «Когда → Если → Что сделать». Условия —
 * общая выборка #635 или формула (каждое условие — И), шаги — те же
 * карточки, что у кнопок (каталог #634 + #436). «Срабатывать и на изменения
 * от кнопок и правил» — защита от каскада, по умолчанию выключена.
 */
export type RuleEditorSection = 'all' | 'main' | 'conditions' | 'steps';

export function RuleEditor({
  rule,
  document: doc,
  category,
  typeId,
  readOnly,
  section = 'all',
  onChange,
}: {
  rule: WorkflowRule;
  document: WorkflowDraftDocument;
  category: ProcessCategory;
  typeId: string;
  readOnly: boolean;
  /** Какие блоки показывать: `'all'` (единой формой) или отдельный раздел диалога. */
  section?: RuleEditorSection;
  onChange: (patch: Partial<Omit<WorkflowRule, 'id'>>) => void;
}) {
  const r = ui.automation.rulesUi;
  const [name, setName] = useState(rule.name);
  const steps = rule.steps.filter(isCatalogStep);
  const lookups = useStepLookups(doc, rule.steps);
  const types = lookups.types.filter((type) => type.archivedAt === null);
  const allowed = WORKFLOW_STEPS_BY_CATEGORY[category] as readonly string[];
  // Для событий реестра (`registry_row_*`) хост — строка реестра: шаги уведомлений,
  // чата, создания задач, связей и смены участников от хоста не поддерживаются (#636).
  const isRegistryRuleEvent =
    rule.event.kind === 'registry_row_created' ||
    rule.event.kind === 'registry_row_updated' ||
    rule.event.kind === 'registry_row_deleted';
  const registryBlockedSteps = new Set<CatalogStepKind>([
    'notify',
    'post_message',
    'create_tasks',
    'link_records',
    'set_participants',
  ]);
  const availableSteps = STEP_KINDS.filter(
    (kind) => allowed.includes(kind) && (!isRegistryRuleEvent || !registryBlockedSteps.has(kind)),
  );
  const setSteps = (next: CatalogStep[]) => onChange({ steps: next });

  const showMain = section === 'all' || section === 'main';
  const showConditions = section === 'all' || section === 'conditions';
  const showSteps = section === 'all' || section === 'steps';

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {showMain ? (
        <>
          <PanelField label={r.name}>
            <Input
              value={name}
              maxLength={80}
              disabled={readOnly}
              className="h-8"
              onChange={(event) => setName(event.target.value)}
              onBlur={() => name !== rule.name && onChange({ name })}
            />
          </PanelField>
          <PanelField label={r.owner} hint={r.ownerHint}>
            <PeopleField
              selectedIds={rule.ownerId ? [rule.ownerId] : []}
              placeholder={r.owner}
              ariaLabel={r.owner}
              disabled={readOnly}
              onToggle={(userId) => onChange({ ownerId: rule.ownerId === userId ? null : userId })}
            />
          </PanelField>
          <SwitchRow
            title={r.enabled}
            checked={rule.enabled}
            disabled={readOnly}
            onChange={(enabled) => onChange({ enabled })}
          />
        </>
      ) : null}
      {showMain || showConditions ? (
        <PhraseGrid>
          {showMain ? (
            <PhraseRow label={r.rowEvent}>
              <RuleEventEditor
                event={rule.event}
                document={doc}
                category={category}
                readOnly={readOnly}
                onChange={(event) => onChange({ event })}
              />
            </PhraseRow>
          ) : null}
          {showConditions ? (
            <RuleConditions
              conditions={rule.conditions}
              category={category}
              typeId={typeId}
              readOnly={readOnly}
              onChange={(conditions) => onChange({ conditions })}
            />
          ) : null}
        </PhraseGrid>
      ) : null}

      {showSteps ? (
        <div className="flex min-w-0 flex-col gap-2">
          {section === 'all' ? <span className="text-[13px] font-medium">{r.rowSteps}</span> : null}
          {steps.length === 0 ? (
            <p className="text-sm text-muted-foreground">{r.stepsEmpty}</p>
          ) : null}
          {steps.map((step, index) => (
            <StepCard<CatalogStep>
              key={step.id ?? `${step.kind}:${index}`}
              step={step}
              number={String(index + 1)}
              index={index}
              count={steps.length}
              category={category}
              typeId={typeId}
              types={types}
              lookups={lookups}
              readOnly={readOnly}
              onChange={(next) => setSteps(steps.map((s, i) => (i === index ? next : s)))}
              onMove={(to) => {
                if (to < 0 || to >= steps.length) return;
                const next = [...steps];
                const [moved] = next.splice(index, 1);
                next.splice(to, 0, moved!);
                setSteps(next);
              }}
              onRemove={() => setSteps(steps.filter((_, i) => i !== index))}
            />
          ))}
          {readOnly || steps.length >= STEP_LIMITS.steps ? null : (
            <AddRuleMenu
              label={ui.automation.steps.add}
              items={availableSteps.map((kind) => ({
                id: kind,
                label: ui.automation.steps.kinds[kind],
                title: ui.automation.steps.kindHints[kind],
                onSelect: () =>
                  setSteps([
                    ...steps,
                    newCatalogStep(kind, category === 'letter' ? 'letter' : 'task'),
                  ]),
              }))}
            />
          )}
        </div>
      ) : null}

      {showMain ? (
        <SwitchRow
          title={r.onAutomation}
          hint={r.onAutomationHint}
          checked={rule.onAutomation}
          disabled={readOnly}
          onChange={(onAutomation) => onChange({ onAutomation })}
        />
      ) : null}
    </div>
  );
}
