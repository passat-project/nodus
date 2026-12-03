import { useState } from 'react';
import type {
  CatalogStep,
  CatalogStepKind,
  CustomFieldDefinition,
  ProcessCategory,
  WorkflowDraftDocument,
  WorkflowRule,
  WorkflowRuleEvent,
} from '@nodus/contracts';
import {
  RECORD_RULE_EVENTS,
  STEP_LIMITS,
  WORKFLOW_STEPS_BY_CATEGORY,
  customFieldKey,
  isCatalogStep,
  ui,
} from '@nodus/contracts';
import { Input } from '@nodus/ui/components/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@nodus/ui/components/select';

import { useCustomFieldDefinitions } from '../../../../../shared/custom-fields/queries.js';
import { useRegistries } from '../../../../../shared/registries/api/registries-api.js';
import { PanelField, SwitchRow } from '../../../../../shared/ui/panel/panel-kit.js';
import { PeopleField } from '../../../../../shared/ui/people-field.js';
import { newCatalogStep } from '../../../model/step-model.js';
import { AddRuleMenu, PhraseGrid, PhraseRow } from '../panel/condition-phrase.js';
import { RuleConditions } from './rule-conditions.js';
import { StepCard } from '../panel/step-card.js';
import { useStepLookups } from '../panel/use-step-lookups.js';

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
export function RuleEditor({
  rule,
  document: doc,
  category,
  typeId,
  readOnly,
  onChange,
}: {
  rule: WorkflowRule;
  document: WorkflowDraftDocument;
  category: ProcessCategory;
  typeId: string;
  readOnly: boolean;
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

  return (
    <div className="flex min-w-0 flex-col gap-4">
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
      <PhraseGrid>
        <PhraseRow label={r.rowEvent}>
          <RuleEventEditor
            event={rule.event}
            document={doc}
            category={category}
            readOnly={readOnly}
            onChange={(event) => onChange({ event })}
          />
        </PhraseRow>
        <RuleConditions
          conditions={rule.conditions}
          category={category}
          typeId={typeId}
          readOnly={readOnly}
          onChange={(conditions) => onChange({ conditions })}
        />
      </PhraseGrid>

      <div className="flex min-w-0 flex-col gap-2">
        <span className="text-[13px] font-medium">{r.rowSteps}</span>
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

      <SwitchRow
        title={r.onAutomation}
        hint={r.onAutomationHint}
        checked={rule.onAutomation}
        disabled={readOnly}
        onChange={(onAutomation) => onChange({ onAutomation })}
      />
    </div>
  );
}

function RuleEventEditor({
  event,
  document: doc,
  category,
  readOnly,
  onChange,
}: {
  event: WorkflowRuleEvent;
  document: WorkflowDraftDocument;
  category: ProcessCategory;
  readOnly: boolean;
  onChange: (event: WorkflowRuleEvent) => void;
}) {
  const r = ui.automation.rulesUi;
  const definitions = (useCustomFieldDefinitions(category).data ?? []) as CustomFieldDefinition[];
  const isRegistryEvent =
    event.kind === 'registry_row_created' ||
    event.kind === 'registry_row_updated' ||
    event.kind === 'registry_row_deleted';
  const { data: registries = [] } = useRegistries({ enabled: !readOnly || isRegistryEvent });
  const stages = doc.stages;
  const make = (kind: (typeof RECORD_RULE_EVENTS)[number]): WorkflowRuleEvent => {
    switch (kind) {
      case 'stage_reached':
        return { kind, stageId: stages[0]?.id ?? '' };
      case 'field_changed':
        return {
          kind,
          field: definitions[0] ? customFieldKey(definitions[0].id) : ('cf.' as never),
        };
      case 'registry_row_created':
      case 'registry_row_updated':
      case 'registry_row_deleted':
        return { kind, registryId: registries[0]?.id ?? '' };
      default:
        return { kind };
    }
  };
  return (
    <div className="flex min-w-0 flex-wrap gap-2">
      <Select
        value={event.kind}
        disabled={readOnly}
        onValueChange={(kind) => onChange(make(kind as (typeof RECORD_RULE_EVENTS)[number]))}
      >
        <SelectTrigger className="w-56 min-w-0" aria-label={r.rowEvent}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" className="nokey">
          {RECORD_RULE_EVENTS.map((kind) => (
            <SelectItem
              key={kind}
              value={kind}
              disabled={kind === 'field_changed' && definitions.length === 0}
            >
              {r.events[kind]}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {event.kind === 'stage_reached' ? (
        <Select
          value={event.stageId || undefined}
          disabled={readOnly}
          onValueChange={(stageId) => onChange({ kind: 'stage_reached', stageId })}
        >
          <SelectTrigger className="w-52 min-w-0" aria-label={r.events.stage_reached}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            {stages.map((stage) => (
              <SelectItem key={stage.id} value={stage.id}>
                {stage.name || '…'}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      {event.kind === 'field_changed' ? (
        <Select
          value={event.field}
          disabled={readOnly}
          onValueChange={(field) => onChange({ kind: 'field_changed', field: field as never })}
        >
          <SelectTrigger className="w-52 min-w-0" aria-label={r.events.field_changed}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            {definitions.map((d) => (
              <SelectItem key={d.id} value={customFieldKey(d.id)}>
                {d.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      {isRegistryEvent ? (
        <Select
          value={event.registryId || undefined}
          disabled={readOnly}
          onValueChange={(registryId) => onChange({ kind: event.kind, registryId })}
        >
          <SelectTrigger className="w-56 min-w-0" aria-label={ui.registries.steps.pickRegistry}>
            <SelectValue placeholder={ui.registries.steps.pickRegistry} />
          </SelectTrigger>
          <SelectContent position="popper" className="nokey">
            {registries.map((reg) => (
              <SelectItem key={reg.id} value={reg.id}>
                {reg.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
    </div>
  );
}
